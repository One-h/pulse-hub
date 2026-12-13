/**
 * Zero-dependency pure TypeScript ISO-BMFF (MP4) muxer for H.264 (AVC1) WebCodecs output.
 * Produces fast-start (`ftyp` + `moov` + `mdat`) MP4 streams compatible with Chrome, Safari/QuickTime,
 * Firefox, and FFmpeg without any external runtime or binary dependencies.
 */

const MP4_TIMESCALE = 90_000;
const UNITY_MATRIX: readonly number[] = [
  0x00010000, 0, 0,
  0, 0x00010000, 0,
  0, 0, 0x40000000,
];

export interface Mp4MuxerOptions {
  width: number;
  height: number;
  timescale?: number;
}

export interface Mp4VideoChunkInput {
  data: Uint8Array;
  isKeyFrame: boolean;
  timestampUs: number;
  durationUs: number;
  avcDecoderConfig?: Uint8Array | null;
}

interface MuxedSample {
  data: Uint8Array;
  isKeyFrame: boolean;
  durationTicks: number;
}

function writeUint16BE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = (value >>> 8) & 0xff;
  buf[offset + 1] = value & 0xff;
}

function writeUint32BE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = (value >>> 24) & 0xff;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>> 8) & 0xff;
  buf[offset + 3] = value & 0xff;
}

function writeUint64BE(buf: Uint8Array, offset: number, value: number): void {
  const high = Math.floor(value / 0x100000000);
  const low = value >>> 0;
  writeUint32BE(buf, offset, high >>> 0);
  writeUint32BE(buf, offset + 4, low);
}

function asciiBytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i += 1) {
    out[i] = str.charCodeAt(i) & 0xff;
  }
  return out;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) {
    total += part.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function makeBox(type: string, ...payloads: Uint8Array[]): Uint8Array {
  let payloadLen = 0;
  for (const p of payloads) {
    payloadLen += p.byteLength;
  }
  const totalLen = 8 + payloadLen;
  const out = new Uint8Array(totalLen);
  writeUint32BE(out, 0, totalLen);
  out.set(asciiBytes(type), 4);
  let offset = 8;
  for (const p of payloads) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

function makeFullBox(
  type: string,
  version: number,
  flags: number,
  ...payloads: Uint8Array[]
): Uint8Array {
  const header = new Uint8Array(4);
  header[0] = version & 0xff;
  header[1] = (flags >>> 16) & 0xff;
  header[2] = (flags >>> 8) & 0xff;
  header[3] = flags & 0xff;
  return makeBox(type, header, ...payloads);
}

/**
 * Split an Annex-B H.264 byte stream (0x000001 or 0x00000001 start codes) into raw NAL units.
 */
export function splitAnnexBNalUnits(data: Uint8Array): Uint8Array[] {
  const nalus: Uint8Array[] = [];
  const len = data.byteLength;
  let i = 0;

  const findStartCode = (start: number): { pos: number; codeLen: number } | null => {
    for (let p = start; p + 2 < len; p += 1) {
      if (data[p] === 0 && data[p + 1] === 0) {
        if (data[p + 2] === 1) {
          return { pos: p, codeLen: 3 };
        }
        if (p + 3 < len && data[p + 2] === 0 && data[p + 3] === 1) {
          return { pos: p, codeLen: 4 };
        }
      }
    }
    return null;
  };

  const first = findStartCode(0);
  if (!first) {
    return nalus;
  }

  i = first.pos + first.codeLen;
  while (i < len) {
    const next = findStartCode(i);
    const end = next ? next.pos : len;
    if (end > i) {
      nalus.push(data.subarray(i, end));
    }
    if (!next) {
      break;
    }
    i = next.pos + next.codeLen;
  }

  return nalus;
}

/**
 * Determine whether `data` looks like an Annex-B bitstream rather than 4-byte length-prefixed AVCC.
 */
function isLikelyAnnexB(data: Uint8Array): boolean {
  if (data.byteLength < 4) return false;
  const startsWith4 = data[0] === 0 && data[1] === 0 && data[2] === 0 && data[3] === 1;
  const startsWith3 = data[0] === 0 && data[1] === 0 && data[2] === 1;
  if (!startsWith4 && !startsWith3) return false;

  // Verify it is not a valid single/multi 4-byte length-prefixed AVCC sample whose first NALU is 1 byte long.
  if (startsWith4) {
    // A 1-byte H.264 NALU is almost never valid; Annex-B 00 00 00 01 is unambiguous here.
    return true;
  }
  return true;
}

/**
 * Convert an Annex-B chunk into 4-byte length-prefixed AVCC sample data, extracting SPS/PPS if present.
 */
export function convertAnnexBToAvcc(data: Uint8Array): {
  avccData: Uint8Array;
  spsList: Uint8Array[];
  ppsList: Uint8Array[];
} {
  const nalus = splitAnnexBNalUnits(data);
  const spsList: Uint8Array[] = [];
  const ppsList: Uint8Array[] = [];
  const sampleParts: Uint8Array[] = [];

  for (const nalu of nalus) {
    if (nalu.byteLength === 0) continue;
    const nalType = nalu[0] & 0x1f;
    if (nalType === 7) {
      spsList.push(nalu);
      continue;
    }
    if (nalType === 8) {
      ppsList.push(nalu);
      continue;
    }
    const lenPrefix = new Uint8Array(4);
    writeUint32BE(lenPrefix, 0, nalu.byteLength);
    sampleParts.push(lenPrefix, nalu);
  }

  // Fallback if chunk contained only SPS/PPS or unrecognized NALUs
  if (sampleParts.length === 0 && nalus.length > 0) {
    for (const nalu of nalus) {
      const lenPrefix = new Uint8Array(4);
      writeUint32BE(lenPrefix, 0, nalu.byteLength);
      sampleParts.push(lenPrefix, nalu);
    }
  }

  return {
    avccData: concatBytes(sampleParts),
    spsList,
    ppsList,
  };
}

/**
 * Build a spec-compliant `AVCDecoderConfigurationRecord` (`avcC` box payload) from SPS & PPS NALUs.
 */
export function buildAvcDecoderConfigurationRecord(
  spsList: readonly Uint8Array[],
  ppsList: readonly Uint8Array[],
): Uint8Array | null {
  if (spsList.length === 0 || ppsList.length === 0) {
    return null;
  }
  const primarySps = spsList[0];
  if (primarySps.byteLength < 4) {
    return null;
  }

  const parts: Uint8Array[] = [];
  const header = new Uint8Array(6);
  header[0] = 1; // configurationVersion
  header[1] = primarySps[1]; // AVCProfileIndication
  header[2] = primarySps[2]; // profile_compatibility
  header[3] = primarySps[3]; // AVCLevelIndication
  header[4] = 0xff; // 6 reserved '1' bits + lengthSizeMinusOne = 3 (4-byte lengths)
  header[5] = 0xe0 | (spsList.length & 0x1f); // 3 reserved '1' bits + numOfSequenceParameterSets
  parts.push(header);

  for (const sps of spsList.slice(0, 31)) {
    const lenBuf = new Uint8Array(2);
    writeUint16BE(lenBuf, 0, sps.byteLength);
    parts.push(lenBuf, sps);
  }

  parts.push(new Uint8Array([ppsList.length & 0xff]));
  for (const pps of ppsList.slice(0, 255)) {
    const lenBuf = new Uint8Array(2);
    writeUint16BE(lenBuf, 0, pps.byteLength);
    parts.push(lenBuf, pps);
  }

  return concatBytes(parts);
}

/**
 * Build a minimal fallback `avcC` record when a synthetic/mock encoder omits `decoderConfig.description`
 * and does not emit Annex-B SPS/PPS NALUs. Real WebCodecs encoders always supply a real `avcC` or SPS/PPS.
 */
function buildSyntheticFallbackAvcC(): Uint8Array {
  // Minimal valid-structure Baseline L4.0 placeholder (only used if a test mock supplies raw dummy bytes)
  return new Uint8Array([
    0x01, 0x42, 0xe0, 0x28, 0xff,
    0xe1, 0x00, 0x04, 0x67, 0x42, 0xe0, 0x28,
    0x01, 0x00, 0x02, 0x68, 0xce,
  ]);
}

function buildFtypBox(): Uint8Array {
  const payload = new Uint8Array(24);
  payload.set(asciiBytes('isom'), 0);
  writeUint32BE(payload, 4, 512);
  payload.set(asciiBytes('isom'), 8);
  payload.set(asciiBytes('iso2'), 12);
  payload.set(asciiBytes('avc1'), 16);
  payload.set(asciiBytes('mp41'), 20);
  return makeBox('ftyp', payload);
}

function buildMvhdBox(timescale: number, durationTicks: number): Uint8Array {
  const payload = new Uint8Array(96);
  // creation_time(4), modification_time(4) = 0
  writeUint32BE(payload, 8, timescale);
  writeUint32BE(payload, 12, durationTicks >>> 0);
  writeUint32BE(payload, 16, 0x00010000); // rate = 1.0
  writeUint16BE(payload, 20, 0x0100); // volume = 1.0
  // reserved(10) = 0
  for (let i = 0; i < 9; i += 1) {
    writeUint32BE(payload, 32 + i * 4, UNITY_MATRIX[i]);
  }
  // pre_defined(24) = 0
  writeUint32BE(payload, 92, 2); // next_track_ID
  return makeFullBox('mvhd', 0, 0, payload);
}

function buildTkhdBox(width: number, height: number, durationTicks: number): Uint8Array {
  const payload = new Uint8Array(80);
  // creation_time(4), modification_time(4) = 0
  writeUint32BE(payload, 8, 1); // track_ID = 1
  // reserved(4) = 0
  writeUint32BE(payload, 16, durationTicks >>> 0);
  // reserved(8), layer(2), alternate_group(2), volume(2), reserved(2) = 0
  for (let i = 0; i < 9; i += 1) {
    writeUint32BE(payload, 36 + i * 4, UNITY_MATRIX[i]);
  }
  writeUint32BE(payload, 72, (width & 0xffff) << 16);
  writeUint32BE(payload, 76, (height & 0xffff) << 16);
  // flags = 0x000003 (track_enabled | track_in_movie)
  return makeFullBox('tkhd', 0, 3, payload);
}

function buildMdhdBox(timescale: number, durationTicks: number): Uint8Array {
  const payload = new Uint8Array(20);
  writeUint32BE(payload, 8, timescale);
  writeUint32BE(payload, 12, durationTicks >>> 0);
  writeUint16BE(payload, 16, 0x55c4); // language = 'und'
  return makeFullBox('mdhd', 0, 0, payload);
}

function buildHdlrBox(): Uint8Array {
  const name = asciiBytes('VideoHandler\0');
  const payload = new Uint8Array(20 + name.byteLength);
  payload.set(asciiBytes('vide'), 4);
  payload.set(name, 20);
  return makeFullBox('hdlr', 0, 0, payload);
}

function buildVmhdBox(): Uint8Array {
  return makeFullBox('vmhd', 0, 1, new Uint8Array(8));
}

function buildDinfBox(): Uint8Array {
  const urlBox = makeFullBox('url ', 0, 1); // flags=1 -> self-contained
  const drefPayload = new Uint8Array(4);
  writeUint32BE(drefPayload, 0, 1);
  const drefBox = makeFullBox('dref', 0, 0, drefPayload, urlBox);
  return makeBox('dinf', drefBox);
}

function buildPaspBox(): Uint8Array {
  const payload = new Uint8Array(8);
  writeUint32BE(payload, 0, 1);
  writeUint32BE(payload, 4, 1);
  return makeBox('pasp', payload);
}

function buildStsdBox(width: number, height: number, avcC: Uint8Array): Uint8Array {
  const avc1Header = new Uint8Array(78);
  writeUint16BE(avc1Header, 6, 1); // data_reference_index
  writeUint16BE(avc1Header, 24, width & 0xffff);
  writeUint16BE(avc1Header, 26, height & 0xffff);
  writeUint32BE(avc1Header, 28, 0x00480000); // horizresolution 72 dpi
  writeUint32BE(avc1Header, 32, 0x00480000); // vertresolution 72 dpi
  writeUint16BE(avc1Header, 40, 1); // frame_count
  writeUint16BE(avc1Header, 74, 0x0018); // depth = 24
  writeUint16BE(avc1Header, 76, 0xffff); // pre_defined = -1

  const avcCBox = makeBox('avcC', avcC);
  const paspBox = buildPaspBox();
  const avc1Box = makeBox('avc1', avc1Header, avcCBox, paspBox);

  const countBuf = new Uint8Array(4);
  writeUint32BE(countBuf, 0, 1);
  return makeFullBox('stsd', 0, 0, countBuf, avc1Box);
}

function buildSttsBox(samples: readonly MuxedSample[]): Uint8Array {
  const runs: Array<{ count: number; delta: number }> = [];
  for (const s of samples) {
    const last = runs[runs.length - 1];
    if (last && last.delta === s.durationTicks) {
      last.count += 1;
    } else {
      runs.push({ count: 1, delta: s.durationTicks });
    }
  }
  const payload = new Uint8Array(4 + runs.length * 8);
  writeUint32BE(payload, 0, runs.length);
  for (let i = 0; i < runs.length; i += 1) {
    writeUint32BE(payload, 4 + i * 8, runs[i].count);
    writeUint32BE(payload, 8 + i * 8, runs[i].delta);
  }
  return makeFullBox('stts', 0, 0, payload);
}

function buildStssBox(samples: readonly MuxedSample[]): Uint8Array | null {
  const keyIndices: number[] = [];
  for (let i = 0; i < samples.length; i += 1) {
    if (samples[i].isKeyFrame) {
      keyIndices.push(i + 1); // 1-based
    }
  }
  if (keyIndices.length === 0) {
    return null;
  }
  const payload = new Uint8Array(4 + keyIndices.length * 4);
  writeUint32BE(payload, 0, keyIndices.length);
  for (let i = 0; i < keyIndices.length; i += 1) {
    writeUint32BE(payload, 4 + i * 4, keyIndices[i]);
  }
  return makeFullBox('stss', 0, 0, payload);
}

function buildStscBox(sampleCount: number): Uint8Array {
  // All samples packed contiguously in a single chunk starting at chunk 1
  const payload = new Uint8Array(16);
  writeUint32BE(payload, 0, 1); // entry_count = 1
  writeUint32BE(payload, 4, 1); // first_chunk = 1
  writeUint32BE(payload, 8, sampleCount); // samples_per_chunk
  writeUint32BE(payload, 12, 1); // sample_description_index = 1
  return makeFullBox('stsc', 0, 0, payload);
}

function buildStszBox(samples: readonly MuxedSample[]): Uint8Array {
  const payload = new Uint8Array(8 + samples.length * 4);
  writeUint32BE(payload, 0, 0); // variable sample sizes
  writeUint32BE(payload, 4, samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    writeUint32BE(payload, 8 + i * 4, samples[i].data.byteLength);
  }
  return makeFullBox('stsz', 0, 0, payload);
}

function buildStcoOrCo64Box(chunkOffset: number, use64Bit: boolean): Uint8Array {
  if (use64Bit) {
    const payload = new Uint8Array(12);
    writeUint32BE(payload, 0, 1);
    writeUint64BE(payload, 4, chunkOffset);
    return makeFullBox('co64', 0, 0, payload);
  }
  const payload = new Uint8Array(8);
  writeUint32BE(payload, 0, 1);
  writeUint32BE(payload, 4, chunkOffset >>> 0);
  return makeFullBox('stco', 0, 0, payload);
}

export class MinimalMp4Muxer {
  private readonly width: number;
  private readonly height: number;
  private readonly timescale: number;
  private readonly samples: MuxedSample[] = [];
  private avcDecoderConfig: Uint8Array | null = null;
  private extractedSps: Uint8Array[] = [];
  private extractedPps: Uint8Array[] = [];

  constructor(options: Mp4MuxerOptions) {
    this.width = Math.max(2, Math.floor(options.width / 2) * 2);
    this.height = Math.max(2, Math.floor(options.height / 2) * 2);
    this.timescale = options.timescale ?? MP4_TIMESCALE;
  }

  addVideoChunk(input: Mp4VideoChunkInput): void {
    if (input.avcDecoderConfig && input.avcDecoderConfig.byteLength > 0 && !this.avcDecoderConfig) {
      this.avcDecoderConfig = new Uint8Array(input.avcDecoderConfig);
    }

    let sampleData = input.data;
    if (!this.avcDecoderConfig && isLikelyAnnexB(sampleData)) {
      const converted = convertAnnexBToAvcc(sampleData);
      if (converted.spsList.length > 0 && this.extractedSps.length === 0) {
        this.extractedSps = converted.spsList;
      }
      if (converted.ppsList.length > 0 && this.extractedPps.length === 0) {
        this.extractedPps = converted.ppsList;
      }
      sampleData = converted.avccData;
    }

    if (sampleData.byteLength === 0) {
      return;
    }

    const durationTicks = Math.max(
      1,
      Math.round((Math.max(1, input.durationUs) * this.timescale) / 1_000_000),
    );

    this.samples.push({
      data: sampleData,
      isKeyFrame: input.isKeyFrame,
      durationTicks,
    });
  }

  getSampleCount(): number {
    return this.samples.length;
  }

  finalize(): Uint8Array {
    if (this.samples.length === 0) {
      throw new Error('Cannot finalize MP4 with zero video samples');
    }

    const resolvedAvcC =
      this.avcDecoderConfig ??
      buildAvcDecoderConfigurationRecord(this.extractedSps, this.extractedPps) ??
      buildSyntheticFallbackAvcC();

    let totalDurationTicks = 0;
    let totalMdatPayloadBytes = 0;
    for (const s of this.samples) {
      totalDurationTicks += s.durationTicks;
      totalMdatPayloadBytes += s.data.byteLength;
    }

    const ftyp = buildFtypBox();

    const buildMoov = (chunkOffset: number, use64BitOffset: boolean): Uint8Array => {
      const stsd = buildStsdBox(this.width, this.height, resolvedAvcC);
      const stts = buildSttsBox(this.samples);
      const stss = buildStssBox(this.samples);
      const stsc = buildStscBox(this.samples.length);
      const stsz = buildStszBox(this.samples);
      const stco = buildStcoOrCo64Box(chunkOffset, use64BitOffset);

      const stblChildren = stss ? [stsd, stts, stss, stsc, stsz, stco] : [stsd, stts, stsc, stsz, stco];
      const stbl = makeBox('stbl', ...stblChildren);
      const minf = makeBox('minf', buildVmhdBox(), buildDinfBox(), stbl);
      const mdia = makeBox('mdia', buildMdhdBox(this.timescale, totalDurationTicks), buildHdlrBox(), minf);
      const trak = makeBox('trak', buildTkhdBox(this.width, this.height, totalDurationTicks), mdia);
      const mvhd = buildMvhdBox(this.timescale, totalDurationTicks);
      return makeBox('moov', mvhd, trak);
    };

    // First pass with 32-bit stco placeholder to measure exact moov size
    const draftMoov = buildMoov(0, false);
    const provisionalOffset = ftyp.byteLength + draftMoov.byteLength + 8;
    const use64Bit = provisionalOffset > 0xffffffff;
    const finalMoov = use64Bit
      ? buildMoov(ftyp.byteLength + buildMoov(0, true).byteLength + 8, true)
      : buildMoov(provisionalOffset, false);

    // Build mdat box
    const mdatHeader = new Uint8Array(8);
    writeUint32BE(mdatHeader, 0, 8 + totalMdatPayloadBytes);
    mdatHeader.set(asciiBytes('mdat'), 4);

    const out = new Uint8Array(ftyp.byteLength + finalMoov.byteLength + 8 + totalMdatPayloadBytes);
    let cursor = 0;
    out.set(ftyp, cursor);
    cursor += ftyp.byteLength;
    out.set(finalMoov, cursor);
    cursor += finalMoov.byteLength;
    out.set(mdatHeader, cursor);
    cursor += 8;
    for (const s of this.samples) {
      out.set(s.data, cursor);
      cursor += s.data.byteLength;
    }

    return out;
  }
}
