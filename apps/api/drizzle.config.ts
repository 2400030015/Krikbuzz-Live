import { defineConfig } from 'drizzle-kit';

// Used only to generate SQL from src/db/schema (no database connection needed).
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema/index.ts',
  out: './drizzle',
  strict: true,
  verbose: true,
});
