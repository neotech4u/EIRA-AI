import {
  MAX_CONVERSATIONS,
  parseConversationRecord,
  sanitizeConversationId,
  sortConversationSummaries,
  summarizeConversation,
  type ConversationRecord,
  type ConversationSummary,
} from "../core/conversation";

/**
 * Local conversation persistence under `<Zotero.Profile.dir>/eira-ai/conversations/`.
 * Never stores API keys or credentials.
 */

function log(message: string, error?: unknown): void {
  const detail = error instanceof Error ? `: ${error.message}` : "";
  Zotero.debug(`[ZRCopilot] ${message}${detail}`);
}

function getStoragePaths(): { dir: string; indexPath: string } | null {
  try {
    const profileDir = (Zotero as any).Profile?.dir as string | undefined;
    if (
      !profileDir ||
      typeof PathUtils?.join !== "function" ||
      typeof IOUtils?.writeUTF8 !== "function"
    ) {
      return null;
    }
    const dir = PathUtils.join(profileDir, "eira-ai", "conversations");
    const indexPath = PathUtils.join(dir, "index.json");
    return { dir, indexPath };
  } catch {
    return null;
  }
}

async function ensureDir(dir: string): Promise<void> {
  await IOUtils.makeDirectory(dir, { ignoreExisting: true, createAncestors: true });
}

async function writeJson(filePath: string, data: unknown): Promise<void> {
  await IOUtils.writeUTF8(filePath, JSON.stringify(data));
}

async function readJson(filePath: string): Promise<unknown | null> {
  try {
    if (!(await IOUtils.exists(filePath))) return null;
    const text = await IOUtils.readUTF8(filePath);
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function rebuildIndex(dir: string): Promise<ConversationSummary[]> {
  const summaries: ConversationSummary[] = [];
  try {
    const children = (await IOUtils.getChildren(dir)) ?? [];
    for (const child of children) {
      if (!child.endsWith(".json") || child.endsWith("index.json")) continue;
      const raw = await readJson(child);
      const parsed = parseConversationRecord(raw);
      if (parsed) {
        summaries.push(summarizeConversation(parsed));
      }
    }
  } catch (error) {
    log("Could not rebuild conversation index", error);
  }
  return sortConversationSummaries(summaries).slice(0, MAX_CONVERSATIONS);
}

export async function listConversations(): Promise<ConversationSummary[]> {
  const paths = getStoragePaths();
  if (!paths) return [];
  try {
    await ensureDir(paths.dir);
    const rawIndex = await readJson(paths.indexPath);
    if (Array.isArray(rawIndex)) {
      const valid = rawIndex.filter(
        (entry): entry is ConversationSummary =>
          Boolean(entry) &&
          typeof entry === "object" &&
          sanitizeConversationId(String((entry as any).id ?? "")) !== null &&
          typeof (entry as any).title === "string" &&
          typeof (entry as any).updatedAt === "number",
      );
      return sortConversationSummaries(valid).slice(0, MAX_CONVERSATIONS);
    }
    const rebuilt = await rebuildIndex(paths.dir);
    await writeJson(paths.indexPath, rebuilt);
    return rebuilt;
  } catch (error) {
    log("Could not list conversations", error);
    return [];
  }
}

export async function loadConversation(
  id: string,
): Promise<ConversationRecord | null> {
  const safeId = sanitizeConversationId(id);
  const paths = getStoragePaths();
  if (!safeId || !paths) return null;
  try {
    const filePath = PathUtils.join(paths.dir, `${safeId}.json`);
    const raw = await readJson(filePath);
    return parseConversationRecord(raw);
  } catch (error) {
    log("Could not load conversation", error);
    return null;
  }
}

export async function saveConversation(
  record: ConversationRecord,
): Promise<ConversationSummary[]> {
  const safeId = sanitizeConversationId(record.id);
  const paths = getStoragePaths();
  if (!safeId || !paths) return [];
  try {
    await ensureDir(paths.dir);
    const filePath = PathUtils.join(paths.dir, `${safeId}.json`);
    const normalized: ConversationRecord = {
      ...record,
      version: 1,
      id: safeId,
    };
    await writeJson(filePath, normalized);

    const existing = await listConversations();
    const next = sortConversationSummaries([
      summarizeConversation(normalized),
      ...existing.filter((entry) => entry.id !== safeId),
    ]);

    // Prune oldest files beyond MAX_CONVERSATIONS so disk usage stays bounded.
    const kept = next.slice(0, MAX_CONVERSATIONS);
    const pruned = next.slice(MAX_CONVERSATIONS);
    for (const stale of pruned) {
      const staleId = sanitizeConversationId(stale.id);
      if (staleId) {
        try {
          await IOUtils.remove(PathUtils.join(paths.dir, `${staleId}.json`), {
            ignoreAbsent: true,
          });
        } catch {
          // Ignore prune failures.
        }
      }
    }

    await writeJson(paths.indexPath, kept);
    return kept;
  } catch (error) {
    log("Could not save conversation", error);
    return [];
  }
}

export async function deleteConversation(
  id: string,
): Promise<ConversationSummary[]> {
  const safeId = sanitizeConversationId(id);
  const paths = getStoragePaths();
  if (!safeId || !paths) return [];
  try {
    await ensureDir(paths.dir);
    const filePath = PathUtils.join(paths.dir, `${safeId}.json`);
    await IOUtils.remove(filePath, { ignoreAbsent: true });

    const existing = await listConversations();
    const kept = existing.filter((entry) => entry.id !== safeId);
    await writeJson(paths.indexPath, kept);
    return kept;
  } catch (error) {
    log("Could not delete conversation", error);
    return [];
  }
}
