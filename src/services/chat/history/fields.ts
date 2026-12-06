import { fail } from './errors.js'

export type Read<T> = (value: unknown) => T
export const invalid = () => fail('backupIncomplete')
export const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid()
export const string: Read<string> = (value) => (typeof value === 'string' ? value : invalid())
export const boolean: Read<boolean> = (value) => (typeof value === 'boolean' ? value : invalid())
export const number: Read<number> = (value) =>
  typeof value === 'number' && Number.isFinite(value) ? value : invalid()
export const count: Read<number> = (value) =>
  Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : invalid()
export const list =
  <T>(read: Read<T>): Read<T[]> =>
  (value) =>
    Array.isArray(value) ? value.map(read) : invalid()
export const oneOf =
  <const T extends string>(...values: T[]): Read<T> =>
  (value) =>
    values.includes(value as T) ? (value as T) : invalid()
