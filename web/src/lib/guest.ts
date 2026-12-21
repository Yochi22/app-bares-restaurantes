// Quién es este celular dentro de la mesa. La clave ("g-xxxx.secreto") vive solo
// aquí: el servidor guarda su hash y el resto de la mesa solo ve el id público.

const memory = new Map<string, string>();
const keyName = (tableId: string) => `barralan-guest-${tableId}`;
const NAME_KEY = "barralan-guest-name";

function read(key: string): string {
  try {
    return localStorage.getItem(key) ?? memory.get(key) ?? "";
  } catch {
    return memory.get(key) ?? "";
  }
}

function write(key: string, value: string): void {
  memory.set(key, value);
  try {
    localStorage.setItem(key, value);
  } catch {
    /* sin almacenamiento vale mientras no se recargue */
  }
}

const hex = (bytes: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");

export function guestKey(tableId: string): string {
  return read(keyName(tableId));
}

export function newGuestKey(tableId: string): string {
  const key = `g-${hex(5)}.${hex(16)}`;
  write(keyName(tableId), key);
  return key;
}

export function myGuestId(tableId: string): string | undefined {
  return guestKey(tableId).split(".")[0] || undefined;
}

export const savedGuestName = () => read(NAME_KEY);
export const saveGuestName = (name: string) => write(NAME_KEY, name);
