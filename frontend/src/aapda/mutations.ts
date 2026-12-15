/**
 * Deliberate frontend bugs for blind mutation testing (Phase 8). Active only in the
 * Vite dev server of the isolated QA stack (VITE_AAPDA_MUTATION). In a production
 * build import.meta.env.DEV is false, so the bundler removes every branch below.
 * SentinelQA never reads this flag.
 */
export const FRONTEND_MUTATIONS = ['frozen-live', 'wrong-video', 'out-of-order'] as const;
export type FrontendMutation = (typeof FRONTEND_MUTATIONS)[number];

export const mutant = (id: FrontendMutation): boolean => import.meta.env.DEV && import.meta.env.VITE_AAPDA_MUTATION === id;
