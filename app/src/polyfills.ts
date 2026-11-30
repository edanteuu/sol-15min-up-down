// Buffer polyfill MUST be imported first, before any ESM import that needs it.
import { Buffer } from 'buffer';

(globalThis as any).Buffer = Buffer;
