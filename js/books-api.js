/**
 * books-api.js — optimistic book entry + Google Books (Arabic-aware) primary lookup
 * with Open Library fallback and local metadata cache.
 */

import { getState, upsert, getRecord, getConfig, uid, todayStr } from './store.js';

const ARABIC = /[\u0600-\u06FF]/;
const GOOGLE_ENDPOINT = 'https://www.googleapis.com/books/v1/volumes';
const OPEN_LIBRARY_ENDPOINT = 'https://openlibrary.org/search.json';

function https(url) {
  return typeof url === 'string' ? url.replace(/^http:\/\//i, 'https://') : null;
}

function detectLanguage(title, explicit, apiLanguage) {
  if (explicit && ['ar', 'en', 'fr', 'other'].includes(explicit)) return explicit;
  if (ARABIC.test(title || '')) return 'ar';
  if (apiLanguage === 'ar') return 'ar';
  if (apiLanguage === 'fr') return 'fr';
  if (apiLanguage === 'en') return 'en';
  return 'other';
}

/** Instantly insert the book, then enrich asynchronously. Never blocks the UI. */
export async function addBook({ title, language } = {}) {
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) throw new Error('A title is required.');
  const record = {
    id: uid('bk'),
    title: cleanTitle,
    authors: [],
    language: detectLanguage(cleanTitle, language),
    coverUrl: null,
    pageCount: null,
    pagesRead: 0,
    status: 'reading',
    sourceApi: 'manual',
    cachedAt: new Date().toISOString()
  };
  await upsert('books', record);
  enrichBook(record.id, cleanTitle).catch((error) => {
    console.warn('[LifeOS] book enrichment failed (local record kept)', error);
  });
  return record;
}

/** Live, debounced-style lookup returning up to four normalized suggestions. */
export async function searchBookSuggestions(query) {
  const title = String(query || '').trim();
  if (title.length < 2) return [];
  const wantsArabic = ARABIC.test(title);

  let items = [];
  try {
    const params = new URLSearchParams({ q: title, maxResults: '4' });
    const key = getConfig().googleBooksKey;
    if (key) params.set('key', key);
    const data = await fetchJson(`${GOOGLE_ENDPOINT}?${params}`);
    const raw = data.items || [];
    const ordered = wantsArabic
      ? [...raw].sort((a, b) => {
          const aAr = ARABIC.test(a.volumeInfo?.title || '') ? 1 : 0;
          const bAr = ARABIC.test(b.volumeInfo?.title || '') ? 1 : 0;
          return bAr - aAr;
        })
      : raw;
    items = ordered.slice(0, 4).map((item) => {
      const info = item.volumeInfo || {};
      return {
        title: info.title || title,
        authors: info.authors || [],
        coverUrl: https(info.imageLinks?.thumbnail || info.imageLinks?.smallThumbnail),
        pageCount: Number(info.pageCount) || null,
        language: detectLanguage(info.title || title, null, info.language),
        sourceApi: 'google_books'
      };
    });
  } catch (_) { /* fall through to Open Library */ }

  if (!items.length) {
    try {
      const data = await fetchJson(`${OPEN_LIBRARY_ENDPOINT}?${new URLSearchParams({ title, limit: '4' })}`);
      items = (data.docs || []).slice(0, 4).map((doc) => ({
        title: doc.title || title,
        authors: (doc.author_name || []).slice(0, 4),
        coverUrl: doc.cover_i ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg` : null,
        pageCount: Number(doc.number_of_pages_median) || null,
        language: detectLanguage(doc.title || title, null, (doc.language || [])[0]),
        sourceApi: 'open_library'
      }));
    } catch (_) { /* offline — no suggestions */ }
  }
  return items;
}

/** Insert a user-picked suggestion directly, keeping its cover metadata. */
export async function addBookWithMetadata(suggestion = {}) {
  const title = String(suggestion.title || '').trim();
  if (!title) throw new Error('Suggestion has no title.');
  const record = {
    id: uid('bk'),
    title,
    authors: Array.isArray(suggestion.authors) ? suggestion.authors : [],
    language: detectLanguage(title, suggestion.language),
    coverUrl: https(suggestion.coverUrl),
    pageCount: Number(suggestion.pageCount) || null,
    pagesRead: 0,
    status: 'reading',
    sourceApi: suggestion.sourceApi || 'manual',
    cachedAt: new Date().toISOString()
  };
  await upsert('books', record);
  return record;
}

export async function updateBook(id, patch = {}) {
  const book = getRecord('books', id);
  if (!book) return null;
  return upsert('books', { ...book, ...patch });
}

async function fetchJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function googleBooksLookup(title) {
  const key = getConfig().googleBooksKey;
  const params = new URLSearchParams({ q: title, maxResults: '3' });
  if (key) params.set('key', key);
  const data = await fetchJson(`${GOOGLE_ENDPOINT}?${params}`);
  const items = data.items || [];
  if (!items.length) return null;

  const wantsArabic = ARABIC.test(title);
  let chosen = items[0];
  if (wantsArabic) {
    chosen = items.find((item) => {
      const info = item.volumeInfo || {};
      return ARABIC.test(info.title || '') || (info.authors || []).some((a) => ARABIC.test(a));
    }) || chosen;
  }

  const info = chosen.volumeInfo || {};
  return {
    title: info.title || title,
    authors: info.authors || [],
    coverUrl: https(info.imageLinks?.thumbnail || info.imageLinks?.smallThumbnail),
    pageCount: Number(info.pageCount) || null,
    language: info.language,
    sourceApi: 'google_books'
  };
}

async function openLibraryLookup(title) {
  const params = new URLSearchParams({ title, limit: '3' });
  const data = await fetchJson(`${OPEN_LIBRARY_ENDPOINT}?${params}`);
  const doc = (data.docs || [])[0];
  if (!doc) return null;
  return {
    title: doc.title || title,
    authors: (doc.author_name || []).slice(0, 4),
    coverUrl: doc.cover_i ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg` : null,
    pageCount: Number(doc.number_of_pages_median) || null,
    language: (doc.language || [])[0],
    sourceApi: 'open_library'
  };
}

/** Upgrade a local record with remote metadata. Falls back automatically. */
export async function enrichBook(id, title) {
  const book = getRecord('books', id);
  if (!book) return null;

  let metadata = null;
  try {
    metadata = await googleBooksLookup(title || book.title);
  } catch (error) {
    console.info('[LifeOS] Google Books unavailable, trying Open Library', error.message);
  }
  if (!metadata) {
    try { metadata = await openLibraryLookup(title || book.title); }
    catch (error) { console.info('[LifeOS] Open Library unavailable, keeping manual entry', error.message); }
  }
  if (!metadata) return book;

  return upsert('books', {
    ...book,
    authors: metadata.authors?.length ? metadata.authors : book.authors,
    coverUrl: metadata.coverUrl || book.coverUrl,
    pageCount: metadata.pageCount || book.pageCount,
    language: detectLanguage(book.title, book.language, metadata.language),
    sourceApi: metadata.sourceApi,
    cachedAt: new Date().toISOString()
  });
}

export function arabicScript(text) {
  return ARABIC.test(text || '');
}

export function getReadingQueue() {
  return getState().books;
}

export { todayStr };
