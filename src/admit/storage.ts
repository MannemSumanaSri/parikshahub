import { s3Storage as open } from '../shared/storage.js';
export type { Storage } from '../shared/storage.js';

export const s3Storage = (endpoint: string) => open(endpoint, 'admit-cards');
