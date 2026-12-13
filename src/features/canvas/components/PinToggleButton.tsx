import React from 'react';

interface PinToggleButtonProps {
  cardId: string;
  pinned: boolean;
  title: string;
  ariaLabel: string;
  onToggle: (cardId: string) => void;
}

export const PinToggleButton: React.FC<PinToggleButtonProps> = ({
  cardId,
  pinned,
  title,
  ariaLabel,
  onToggle,
}) => (
  <button
    type="button"
    data-pin-btn={cardId}
    aria-pressed={pinned}
    aria-label={ariaLabel}
    title={title}
    className={`mini-btn mini-btn-pin ${pinned ? 'is-pinned' : ''}`}
    onClick={() => onToggle(cardId)}
  >
    <svg
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      style={{ transform: pinned ? 'rotate(0deg)' : 'rotate(-35deg)' }}
    >
      <path
        d="M5.5 2.5h5l-.6 3.7 1.9 1.9v1.2H8.6V14l-.6.7-.6-.7V9.3H4.2V8.1l1.9-1.9-.6-3.7z"
        fill={pinned ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
    </svg>
  </button>
);
