export interface Book {
  title: string;
  author: string;
  rating: number;
  dateRead?: string;
  imageUrl?: string;
  link?: string;
}

/** The books on a shelf, or null when the list can't be loaded. */
async function fetchShelf(shelf: string): Promise<Book[] | null> {
  const url = `https://www.goodreads.com/review/list_rss/17449496?shelf=${shelf}&per_page=50&sort=date_read`;
  try {
    const res = await fetch(url); // runs at build time
    const xml = res.ok ? await res.text() : "";
    if (!/<rss\b/.test(xml)) throw new Error(`answered ${res.status} without a list`);

    const items = xml.match(/<item>([\s\S]*?)<\/item>/g) || [];
    return items.map((item) => {
      const get = (tag: string) => {
        const m = item.match(new RegExp(`<${tag}[^>]*><!\\[CDATA\\[([\\s\\S]*?)\\]\\]><\\/${tag}>|<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`));
        return m ? (m[1] || m[2] || "").trim() : "";
      };

      const title = get("title");
      const author = get("author_name");
      const rating = parseInt(get("user_rating") || "0", 10);
      const dateRead = get("user_read_at") || get("user_date_added");
      const link = get("link");

      const imgMatch = item.match(/src="(https:\/\/i\.gr-assets\.com\/[^"]+)"/); // the one picture host in public/_headers
      const imageUrl = imgMatch ? imgMatch[1].replace(/\._S[XY]\d+_/, "._SX150_") : "";

      return { title, author, rating, dateRead, imageUrl, link };
    }).filter((b) => b.title);
  } catch (e) {
    console.warn(`books: the "${shelf}" shelf ${e instanceof Error ? e.message : "failed"}`);
    return null;
  }
}

export async function getReadBooks(): Promise<Book[] | null> {
  return fetchShelf("read");
}

export async function getToReadBooks(): Promise<Book[] | null> {
  return fetchShelf("to-read");
}
