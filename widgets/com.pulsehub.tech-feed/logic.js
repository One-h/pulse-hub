function formatTime(ts) {
  const d = typeof ts === 'number' && ts > 0 ? new Date(ts) : new Date();
  return (
    String(d.getHours()).padStart(2, '0') +
    ':' +
    String(d.getMinutes()).padStart(2, '0') +
    ':' +
    String(d.getSeconds()).padStart(2, '0')
  );
}

function extractDomain(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return 'news.ycombinator.com';
  const m = rawUrl.match(/^https?:\/\/([^/?#]+)/i);
  return m ? m[1].replace(/^www\./i, '') : 'news.ycombinator.com';
}

function parseRssItems(xml) {
  const out = [];
  const itemRe = /<(?:item|entry)\b[^>]*>([\s\S]*?)<\/(?:item|entry)>/gi;
  let match;
  while ((match = itemRe.exec(xml)) !== null && out.length < 12) {
    const chunk = match[1] || '';
    const titleMatch = chunk.match(/<title[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i);
    const linkMatch =
      chunk.match(/<link[^>]*href=["']([^"']+)["']/i) ||
      chunk.match(/<link[^>]*>([\s\S]*?)<\/link>/i);
    const title = (titleMatch?.[1] || '').replace(/<[^>]+>/g, '').trim();
    const url = (linkMatch?.[1] || '').trim();
    if (title) {
      out.push({
        id: 'rss-' + out.length,
        title,
        url,
        domain: extractDomain(url),
        points: null,
        comments: null,
        author: 'rss',
      });
    }
  }
  return out;
}

function normalizeStories(rawPayload) {
  if (typeof rawPayload === 'string' && rawPayload.includes('<')) {
    return parseRssItems(rawPayload);
  }
  let arr = [];
  if (Array.isArray(rawPayload)) {
    arr = rawPayload;
  } else if (rawPayload && typeof rawPayload === 'object') {
    if (Array.isArray(rawPayload.hits)) arr = rawPayload.hits;
    else if (Array.isArray(rawPayload.items)) arr = rawPayload.items;
    else if (Array.isArray(rawPayload.stories)) arr = rawPayload.stories;
    else if (typeof rawPayload.xml === 'string') return parseRssItems(rawPayload.xml);
  }
  return arr
    .filter((item) => item && typeof item === 'object' && (item.title || item.story_title))
    .slice(0, 12)
    .map((item, idx) => {
      const url = String(item.url || item.story_url || item.link || '');
      return {
        id: String(item.objectID || item.id || idx),
        title: String(item.title || item.story_title || '').trim(),
        url,
        domain: extractDomain(url),
        points: typeof item.points === 'number' ? item.points : null,
        comments: typeof item.num_comments === 'number' ? item.num_comments : null,
        author: String(item.author || ''),
      };
    });
}

function channelLabel(tag, isZh) {
  if (tag === 'show_hn') return 'Show HN';
  if (tag === 'ask_hn') return 'Ask HN';
  return isZh ? '热门头条' : 'Top Stories';
}

export function onEvent(event, state, config, meta = {}) {
  const isZh = meta?.locale === 'zh-CN';
  const rawPayload = event?.payload;
  const p = rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload) ? rawPayload : {};

  const feedTag =
    config?.feedTag === 'show_hn' || config?.feedTag === 'ask_hn' ? config.feedTag : 'front_page';
  const maxItems =
    typeof config?.maxItems === 'number' && config.maxItems > 0 ? Math.min(12, Math.round(config.maxItems)) : 6;

  const overrides = {
    overrideBg: p.overrideBg ?? state?.overrideBg ?? config?.overrideBg ?? null,
    overrideAccent: p.overrideAccent ?? state?.overrideAccent ?? config?.overrideAccent ?? null,
    overrideBorder: p.overrideBorder ?? state?.overrideBorder ?? config?.overrideBorder ?? null,
    overrideText: p.overrideText ?? state?.overrideText ?? config?.overrideText ?? null,
  };

  let aiSummary = typeof state?.aiSummary === 'string' ? state.aiSummary : '';
  if (event?.topic === 'feed.tech.summary') {
    if (typeof p.text === 'string' && p.text.trim()) aiSummary = p.text;
    else if (typeof p.result === 'string' && p.result.trim()) aiSummary = p.result;
  }

  let stories = Array.isArray(state?.stories) ? state.stories : [];
  if (
    event?.topic === 'feed.tech' &&
    event?.source !== 'ui:locale' &&
    event?.source !== 'ui:config' &&
    (typeof rawPayload === 'string' ||
      Array.isArray(rawPayload) ||
      Array.isArray(p.hits) ||
      Array.isArray(p.items) ||
      Array.isArray(p.stories) ||
      typeof p.xml === 'string')
  ) {
    stories = normalizeStories(rawPayload);
  }

  const visible = stories.slice(0, maxItems);
  const topPoints = visible.reduce((acc, s) => Math.max(acc, s.points || 0), 0);

  const blocks = [
    {
      type: 'table',
      id: 'tech-feed-table',
      compact: true,
      columns: [
        { key: 'title', label: isZh ? '精选条目' : 'Story', align: 'left' },
        { key: 'score', label: isZh ? '热度' : 'Score', align: 'right' },
      ],
      rows:
        visible.length > 0
          ? visible.map((story) => ({
              title: `${story.title} (${story.domain})`,
              score:
                story.points !== null
                  ? {
                      text: `▲ ${story.points}`,
                      tone: story.points >= 200 ? 'warning' : 'accent',
                      badge: true,
                    }
                  : { text: 'RSS', tone: 'muted', badge: true },
            }))
          : [
              {
                title: isZh ? '等待拉取技术资讯…' : 'Waiting for stories…',
                score: { text: '—', tone: 'muted', badge: true },
              },
            ],
    },
  ];

  if (aiSummary.trim()) {
    blocks.push({
      type: 'markdown',
      id: 'tech-feed-ai-summary',
      content: aiSummary,
    });
  }

  return {
    title: isZh ? '技术资讯速览' : 'Tech News Feed',
    subtitle: `Hacker News · ${channelLabel(feedTag, isZh)}`,
    badge:
      visible.length > 0
        ? topPoints > 0
          ? `▲ ${topPoints}`
          : isZh ? `${visible.length} 条` : `${visible.length} items`
        : isZh ? '待同步' : 'pending',
    badgeTone: visible.length > 0 ? 'accent' : 'muted',
    feedTag,
    stories,
    blocks,
    footer: `Tech Feed · ${formatTime(event.ts)}`,
    ...(aiSummary ? { aiSummary } : {}),
    ...(state?.aiActionMeta ? { aiActionMeta: state.aiActionMeta } : {}),
    ...overrides,
  };
}

export function toContext(state = {}, config = {}) {
  const stories = Array.isArray(state?.stories) ? state.stories : [];
  return {
    feedTag: config?.feedTag || state?.feedTag || 'front_page',
    count: stories.length,
    stories: stories.slice(0, 10).map((s) => ({
      title: s.title,
      domain: s.domain,
      url: s.url,
      points: s.points,
      comments: s.comments,
    })),
  };
}
