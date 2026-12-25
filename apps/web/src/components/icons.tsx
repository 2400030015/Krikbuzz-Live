import type { ReactNode } from 'react';

const Icon = ({ children }: { children: ReactNode }) => (
  <svg
    viewBox="0 0 24 24"
    aria-hidden="true"
    className="size-6 shrink-0 fill-none stroke-current stroke-2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {children}
  </svg>
);

/** A cricket ball with its seam. */
export const BallIcon = () => (
  <Icon>
    <circle cx="12" cy="12" r="9" />
    <path d="M9 3.6c3 4.8 3 12 0 16.8M15 3.6c-3 4.8-3 12 0 16.8" />
  </Icon>
);
export const CardIcon = () => (
  <Icon>
    <rect x="3.5" y="4" width="17" height="16" rx="2" />
    <path d="M3.5 9.5h17M3.5 14.7h17M14.5 9.5V20" />
  </Icon>
);
export const ChatIcon = () => (
  <Icon>
    <path d="M4 5h16v11h-8.5L7 20v-4H4z" />
  </Icon>
);
export const RanksIcon = () => (
  <Icon>
    <path d="M4 20v-7h5v7M9.5 20V5h5v15M15 20v-10h5v10M3 20h18" />
  </Icon>
);
export const AskIcon = () => (
  <Icon>
    <circle cx="12" cy="12" r="9" />
    <path d="M9.5 9.300a2.6 2.6 0 1 1 3.7 2.700c-.8.4-1.2.9-1.2 1.800M12 17h.01" />
  </Icon>
);
export const MicIcon = () => (
  <Icon>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5.5 11.500a6.5 6.5 0 0 0 13 0M12 18v3" />
  </Icon>
);
export const BellIcon = () => (
  <Icon>
    <path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.500h4" />
  </Icon>
);
export const InstallIcon = () => (
  <Icon>
    <path d="M12 4v10M8 10.500l4 4 4-4M5 19.500h14" />
  </Icon>
);

/** The mark: a number plate on its hooks. */
export const Mark = () => (
  <svg viewBox="0 0 32 32" aria-hidden="true" className="size-8 shrink-0">
    <rect width="32" height="32" rx="7" fill="#0f4335" />
    <rect x="7" y="5" width="18" height="22" rx="2" fill="#f6eedb" />
    <circle cx="11" cy="7.8" r="1" fill="#0a2f25" />
    <circle cx="21" cy="7.8" r="1" fill="#0a2f25" />
    <path
      d="M11 11h3.200v5l4-5h3.700l-4.6 5.700L22 24h-3.800l-3-5.1-1 1.200V24H11z"
      fill="#bd1c30"
    />
  </svg>
);
