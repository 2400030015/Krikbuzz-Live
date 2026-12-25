import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach } from 'vitest';
import { cleanup } from '@testing-library/react';

beforeEach(() => {
  sessionStorage.setItem('krikbuzz.intro', '1'); // the opening film has its own test
});
afterEach(() => {
  cleanup();
});
