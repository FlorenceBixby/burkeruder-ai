/** The list at an address. Anything else that comes back is an error. */
export async function loadList<T>(url: string): Promise<T[]> {
  const res = await fetch(url);
  const data: unknown = await res.json();
  if (!res.ok || !Array.isArray(data)) throw new Error("The list couldn't be loaded.");
  return data as T[];
}
