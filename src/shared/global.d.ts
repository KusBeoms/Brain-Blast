import { BrainBlastAPI } from './contracts';

declare global {
  interface Window { brainBlast: BrainBlastAPI; }
}

export {};
