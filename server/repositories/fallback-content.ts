/**
 * Content repository that reads from a primary store (Cloudflare KV) and falls back to
 * the bundled static copy (server/content/*.json) when KV is missing an entry or errors.
 *
 * - getEntry: KV first; on miss or error, the local entry.
 * - listKeys / listNestedKeys: union of KV and local keys, KV metadata wins on duplicates.
 * - putEntry / purgeEntries: written to KV only (local content is read-only).
 */
import * as Sentry from '@sentry/remix';
import type { BaseEntry, ContentStoreEntry, ContentType, EntryMetadata } from '../entities/content';
import type { IContentRepository } from './content-repository';

export class FallbackContent implements IContentRepository {
  #primary: IContentRepository;
  #fallback: IContentRepository;

  constructor(primary: IContentRepository, fallback: IContentRepository) {
    this.#primary = primary;
    this.#fallback = fallback;
  }

  async #tryPrimary<T>(op: string, fn: () => Promise<T>): Promise<T | undefined> {
    try {
      return await fn();
    } catch (err) {
      console.error(`FallbackContent: primary ${op} failed, using local content`, err);
      Sentry.captureException(err, { level: 'warning', tags: { content_fallback: op } });
      return undefined;
    }
  }

  #mergeKeys(primary: BaseEntry[] | undefined, fallback: BaseEntry[]): BaseEntry[] {
    const bySlug = new Map<string, BaseEntry>();
    for (const entry of fallback) bySlug.set(entry.slug, entry);
    for (const entry of primary ?? []) bySlug.set(entry.slug, entry);
    return [...bySlug.values()];
  }

  async getEntry(type: ContentType, slug: string): Promise<ContentStoreEntry | undefined> {
    const entry = await this.#tryPrimary('getEntry', () => this.#primary.getEntry(type, slug));
    return entry ?? this.#fallback.getEntry(type, slug);
  }

  async putEntry(
    type: ContentType,
    slug: string,
    metadata: EntryMetadata,
    entry: ContentStoreEntry['data'],
  ): Promise<undefined> {
    await this.#tryPrimary('putEntry', () => this.#primary.putEntry(type, slug, metadata, entry));
    return undefined;
  }

  async listKeys(type: ContentType): Promise<BaseEntry[]> {
    const [primary, fallback] = await Promise.all([
      this.#tryPrimary('listKeys', () => this.#primary.listKeys(type)),
      this.#fallback.listKeys(type),
    ]);
    return this.#mergeKeys(primary, fallback);
  }

  async listNestedKeys(type: ContentType, nested: string): Promise<BaseEntry[]> {
    const [primary, fallback] = await Promise.all([
      this.#tryPrimary('listNestedKeys', () => this.#primary.listNestedKeys(type, nested)),
      this.#fallback.listNestedKeys(type, nested),
    ]);
    return this.#mergeKeys(primary, fallback);
  }

  async purgeEntries(type: ContentType, entries: BaseEntry[]): Promise<undefined> {
    return this.#primary.purgeEntries(type, entries);
  }
}
