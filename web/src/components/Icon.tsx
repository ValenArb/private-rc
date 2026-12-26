const PATHS = {
  home: 'M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z',
  chats: 'M4 5h16v11H11l-4 4v-4H4z',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5h4',
  sliders: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.8v4.4M9 14.8v4.4',
  plus: 'M12 5v14M5 12h14',
  laptop: 'M6 5h12a1 1 0 0 1 1 1v9H5V6a1 1 0 0 1 1-1zM3 19h18',
  send: 'M12 19V5M6 11l6-6 6 6',
  stop: 'M7 7h10v10H7z',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 4M15.5 9.5h.01',
  close: 'M6 6l12 12M18 6L6 18',
  back: 'M14.5 5l-7 7 7 7',
  next: 'M9.5 5l7 7-7 7',
  down: 'M12 5v14M6 13l6 6 6-6',
  terminal: 'M4 5h16v14H4zM7.5 10l2.5 2-2.5 2M13 14.5h3.5',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.5L20 20',
  edit: 'M4 20l1-4L16 5l3 3L8 19zM14 7l3 3',
  checklist: 'M4 6.5l1.5 1.5L8 5M4 13.5L5.5 15 8 12M11.5 7H20M11.5 14H20M11.5 19H20',
  agent: 'M12 4v4M7 20v-4a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v4M12 8v6M12 4h.01M7 20h.01M17 20h.01',
  globe: 'M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17zM3.5 12h17M12 3.5c5 5 5 12 0 17M12 3.5c-5 5-5 12 0 17',
  tool: 'M14.5 6.5a4 4 0 0 1 5-1.5l-2.5 2.5 1.5 1.5L21 6.5a4 4 0 0 1-5.5 5L8 19a2.1 2.1 0 0 1-3-3l7.5-7.5a4 4 0 0 1 2-2z',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  key: 'M8 15.5a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 11.5h9M18 11.5V15',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  download: 'M12 4v11M7 10.5l5 5 5-5M5 20h14',
  dots: 'M5.5 12h.01M12 12h.01M18.5 12h.01',
  refresh: 'M19 12a7 7 0 1 1-2-5l2 2M19 4v5h-5',
  warning: 'M12 4l9 16H3zM12 10v4.5M12 17.3h.01',
  fork: 'M7 4v16M7 14c7 0 10-2 10-7M14 9l3-3 3 3',
  play: 'M8 5l11 7-11 7z',
  trash: 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13',
  question: 'M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .8-1 1.7M12 16.5h.01',
  spark: 'M12 4l1.8 6.2L20 12l-6.2 1.8L12 20l-1.8-6.2L4 12l6.2-1.8z',
  folder: 'M3 6h6l2 2h10v11H3z',
  history: 'M5 12a7 7 0 1 0 2-5L5 9M5 4v5h5M12 8v4.5l3 1.5',
  shield: 'M12 3.5l7.5 3v5c0 4.5-3 7.5-7.5 9-4.5-1.5-7.5-4.5-7.5-9v-5z',
  logout: 'M14 4h5v16h-5M4 12h10M10.5 8.5L14 12l-3.5 3.5',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, className = '' }: { name: IconName; className?: string }) {
  return (
    <svg className={`icon icon-${name} ${className}`} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}

export function Logo() {
  return (
    <svg className="logo" viewBox="0 0 100 100" aria-hidden="true" focusable="false">
      <rect className="logo-bg" width="100" height="100" rx="23" />
      <path className="logo-mark" d="M37 77V42a18 18 0 1 1 18 18" />
      <path className="logo-mark" d="M55 60a18 18 0 0 1-18-18" />
      <circle className="logo-dot" cx="55" cy="42" r="6.2" />
    </svg>
  );
}
