// Tiny inline icon set (stroke icons, 20px) — no icon library needed.
type Props = { size?: number };

const base = (size = 20) => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
});

export const IconGrid = ({ size }: Props) => (
  <svg {...base(size)}><rect x="3" y="3" width="7" height="7" rx="2" /><rect x="14" y="3" width="7" height="7" rx="2" /><rect x="3" y="14" width="7" height="7" rx="2" /><rect x="14" y="14" width="7" height="7" rx="2" /></svg>
);
export const IconMap = ({ size }: Props) => (
  <svg {...base(size)}><path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2Z" /><path d="M9 4v14M15 6v14" /></svg>
);
export const IconAlert = ({ size }: Props) => (
  <svg {...base(size)}><path d="M12 3 2 20h20L12 3Z" /><path d="M12 10v4M12 17h.01" /></svg>
);
export const IconRoute = ({ size }: Props) => (
  <svg {...base(size)}><circle cx="6" cy="18" r="2.5" /><circle cx="18" cy="6" r="2.5" /><path d="M8.5 18H15a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h6.5" /></svg>
);
export const IconBus = ({ size }: Props) => (
  <svg {...base(size)}><rect x="4" y="3" width="16" height="14" rx="3" /><path d="M4 11h16M8 17v3M16 17v3" /><circle cx="8" cy="14" r=".8" /><circle cx="16" cy="14" r=".8" /></svg>
);
export const IconUsers = ({ size }: Props) => (
  <svg {...base(size)}><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14.5a6.5 6.5 0 0 1 3.5 5.5" /></svg>
);
export const IconSeat = ({ size }: Props) => (
  <svg {...base(size)}><path d="M7 4v9h10M7 13l-1 7M17 13l1 7M10 4h4" /></svg>
);
export const IconTicket = ({ size }: Props) => (
  <svg {...base(size)}><path d="M3 8a2 2 0 0 0 0 4v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4a2 2 0 0 1 0-4V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v2Z" /><path d="M13 4v16" strokeDasharray="2 3" /></svg>
);
export const IconClock = ({ size }: Props) => (
  <svg {...base(size)}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
);
export const IconChevronLeft = ({ size }: Props) => (
  <svg {...base(size)}><path d="m15 18-6-6 6-6" /></svg>
);
export const IconPin = ({ size }: Props) => (
  <svg {...base(size)}><path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21Z" /><circle cx="12" cy="9.5" r="2.5" /></svg>
);
export const IconCalendar = ({ size }: Props) => (
  <svg {...base(size)}><rect x="3" y="5" width="18" height="16" rx="3" /><path d="M3 10h18M8 3v4M16 3v4" /></svg>
);
export const IconClose = ({ size }: Props) => (
  <svg {...base(size)}><path d="M6 6l12 12M18 6 6 18" /></svg>
);
export const IconChevronDown = ({ size }: Props) => (
  <svg {...base(size)}><path d="m6 9 6 6 6-6" /></svg>
);
export const IconPlus = ({ size }: Props) => (
  <svg {...base(size)}><path d="M12 5v14M5 12h14" /></svg>
);
export const IconLeaf =({ size }: Props) => (
  <svg width={size ?? 22} height={size ?? 22} viewBox="0 0 24 24" fill="none" stroke="#8CF000" strokeWidth={2.4} strokeLinecap="round"><path d="M5 19c2-9 8-13 15-14-1 8-6 13-13 14" /><path d="M5 19 12 12" /></svg>
);
export const IconWallet = ({ size }: Props) => (
  <svg {...base(size)}><path d="M4 7a2 2 0 0 1 2-2h11v4" /><rect x="3" y="7" width="18" height="13" rx="2.5" /><path d="M16 13.5h2" /></svg>
);
export const IconActivity = ({ size }: Props) => (
  <svg {...base(size)}><path d="M3 12h4l3-8 4 16 3-8h4" /></svg>
);
export const IconDatabase = ({ size }: Props) => (
  <svg {...base(size)}><ellipse cx="12" cy="5" rx="8" ry="3" /><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5" /><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" /></svg>
);
