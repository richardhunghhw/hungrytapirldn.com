/**
 * One-time snapshot of Notion content into server/content/{type}.json, the static copy
 * served when KV is missing an entry (or always, with USE_LOCAL_CONTENT=true).
 *
 * Uses the same Notion -> content-store transformation as /api/refresh-content, but
 * collects the entries in memory instead of writing them to KV. Image URLs are resolved
 * to the existing ImageKit copies (images are uploaded only if ImageKit doesn't have them).
 *
 * Usage (values from the PROD environment):
 *   NODE_ENV=PROD \
 *   NOTION_API_SECRET=... \
 *   NOTION_API_DB_GENERAL=... NOTION_API_DB_BLOG=... NOTION_API_DB_FAQ=... \
 *   NOTION_API_DB_PRODUCT=... NOTION_API_DB_STALLDATE=... \
 *   IMAGEKIT_PUBLIC_KEY=... IMAGEKIT_PRIVATE_KEY=... \
 *   npx tsx scripts/export-content-notion.ts
 *
 * NODE_ENV selects the Notion "Environment" filter and the Stripe ID column (PROD vs TEST).
 * Review the diff of server/content/*.json, then commit.
 */
import { writeFileSync, mkdirSync } from 'fs';
import { join } from 'path';

import { allContentTypes, type BaseEntry, type ContentStoreEntry, type ContentType, type EntryMetadata } from '~/server/entities/content';
import type { IContentRepository } from '~/server/repositories/content-repository';
import { Notion, type TypeToDbMap } from '~/server/repositories/notion';
import { ImageKit } from '~/server/repositories/imagekit';
import { Image } from '~/server/services/image';
import { ApiRefresh } from '~/server/services/api-refresh';

class CollectingContent implements IContentRepository {
  entries: Record<ContentType, ContentStoreEntry[]> = { general: [], blog: [], product: [], faq: [], stalldate: [] };

  async getEntry(type: ContentType, slug: string) {
    return this.entries[type].find((e) => e.slug === slug);
  }
  async putEntry(type: ContentType, slug: string, metadata: EntryMetadata, data: ContentStoreEntry['data']) {
    this.entries[type].push({ type, slug, metadata, data } as ContentStoreEntry);
    return undefined;
  }
  async listKeys(type: ContentType): Promise<BaseEntry[]> {
    return this.entries[type];
  }
  async listNestedKeys(type: ContentType, nested: string): Promise<BaseEntry[]> {
    return this.entries[type].filter((e) => e.slug.startsWith(`${nested}~`));
  }
  async purgeEntries() {
    return undefined;
  }
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing env var ${name}`);
  return value;
}

async function main() {
  const nodeEnv = required('NODE_ENV');
  const dbs = allContentTypes().reduce(
    (acc, type) => ((acc[type] = required(`NOTION_API_DB_${type.toUpperCase()}`)), acc),
    {} as TypeToDbMap,
  );
  const notion = new Notion(nodeEnv, required('NOTION_API_SECRET'), dbs);
  const image = new Image(new ImageKit(required('IMAGEKIT_PRIVATE_KEY'), required('IMAGEKIT_PUBLIC_KEY')));
  const store = new CollectingContent();

  await new ApiRefresh(nodeEnv === 'PROD', image, store, notion).refreshAllEntries(false, [], false);

  const outputDir = join(process.cwd(), 'server', 'content');
  mkdirSync(outputDir, { recursive: true });
  for (const type of allContentTypes()) {
    const entries = [...store.entries[type]].sort((a, b) => a.slug.localeCompare(b.slug));
    writeFileSync(join(outputDir, `${type}.json`), JSON.stringify(entries, null, 2) + '\n');
    console.log(`server/content/${type}.json: ${entries.length} entries`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
