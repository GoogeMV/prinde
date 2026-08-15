import { randomBytes } from "node:crypto";
import { customAlphabet } from "nanoid";

// Base58: no 0/O/I/l, so ids survive being read aloud or handwritten.
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export const generateInboxId = customAlphabet(ALPHABET, 10);

export function generateInspectToken(): string {
  return randomBytes(16).toString("hex");
}
