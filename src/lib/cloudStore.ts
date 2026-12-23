import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import type {
  ChatMessage,
  DocumentInsights,
  DocumentPageContent,
  DocumentPageSummary,
  DocumentRecord,
  EventInfoItem,
  ExtractedTable,
  ExtractionMethod,
  HistoryEntry,
  InsightCaution,
  InsightCitationItem,
  SuggestedQuestion,
  SuggestedQuestionCategory,
  VerificationStatus,
  VerifiedCitation,
} from '../types/festora';
import { auth, db, handleFirestoreError, OperationType } from './firebase';

export interface ExportedPagePayload {
  pageNumber: number;
  text: string;
  nativeText?: string;
  ocrText?: string;
  preview: string;
  charCount: number;
  wordCount: number;
  detectedSections: string[];
  hasImages: boolean;
  needsOcr: boolean;
  extractionMethod: ExtractionMethod;
  ocrUsed: boolean;
  ocrConfidence?: number;
  lowOcrConfidence: boolean;
  hasConflicts: boolean;
  tableCount: number;
}

function clampString(val: string | undefined, maxLen: number): string {
  return (val ?? '').slice(0, maxLen);
}

function toIsoString(ts: unknown): string {
  if (ts instanceof Timestamp) {
    return ts.toDate().toISOString();
  }
  if (typeof ts === 'string' && ts.trim()) {
    return ts;
  }
  return new Date().toISOString();
}

function buildTopSections(pages: ExportedPagePayload[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of pages) {
    for (const s of p.detectedSections ?? []) {
      const clean = s.trim().slice(0, 100);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(clean);
      }
      if (out.length >= 12) return out;
    }
  }
  return out;
}

function isSameActiveUser(uid: string): boolean {
  return auth.currentUser !== null && auth.currentUser.uid === uid;
}

export async function upsertUserProfile(user: User): Promise<void> {
  if (!isSameActiveUser(user.uid)) return;

  const profilePath = `users/${user.uid}/private/profile`;
  const ref = doc(db, 'users', user.uid, 'private', 'profile');
  let op: OperationType = OperationType.GET;

  try {
    // Ensure a valid auth token is ready before Firestore evaluates owner rules.
    await user.getIdToken();
    if (!isSameActiveUser(user.uid)) return;

    const existing = await getDoc(ref);
    if (!isSameActiveUser(user.uid)) return;

    const displayName = clampString(
      user.displayName?.trim() || user.email?.split('@')[0] || 'Google User',
      120
    );
    const email = clampString(user.email || '', 254);
    const photoURL = user.photoURL ? clampString(user.photoURL, 512) : undefined;

    if (!existing.exists()) {
      op = OperationType.CREATE;
      await setDoc(ref, {
        uid: user.uid,
        email,
        displayName,
        ...(photoURL ? { photoURL } : {}),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      op = OperationType.UPDATE;
      await updateDoc(ref, {
        email,
        displayName,
        ...(photoURL ? { photoURL } : {}),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    // Ignore stale in-flight rejections caused by signing out or switching accounts.
    if (!isSameActiveUser(user.uid)) return;
    handleFirestoreError(error, op, profilePath);
  }
}

export async function saveUserDocumentWithPages(
  uid: string,
  record: DocumentRecord,
  exportedPages: ExportedPagePayload[]
): Promise<void> {
  const docPath = `users/${uid}/documents/${record.id}`;
  const docRef = doc(db, 'users', uid, 'documents', record.id);

  try {
    const topSections = buildTopSections(exportedPages);
    const payload: Record<string, unknown> = {
      id: record.id,
      ownerId: uid,
      filename: clampString(record.filename, 160),
      sizeBytes: Math.max(1, Math.min(20971520, Math.round(record.sizeBytes))),
      totalPages: Math.max(1, Math.min(2000, Math.round(record.totalPages))),
      totalWords: Math.max(0, Math.min(5000000, Math.round(record.totalWords))),
      totalChars: Math.max(0, Math.min(50000000, Math.round(record.totalChars))),
      hasPrivatePdf: Boolean(record.hasPrivatePdf),
      processingStatus: 'ready',
      ...(record.ocrNotice ? { ocrNotice: clampString(record.ocrNotice, 1500) } : {}),
      ...(typeof record.ocrAverageConfidence === 'number'
        ? {
            ocrAverageConfidence: Math.max(
              0,
              Math.min(100, Math.round(record.ocrAverageConfidence))
            ),
          }
        : {}),
      ...(typeof record.processingTimeMs === 'number'
        ? {
            processingTimeMs: Math.max(
              0,
              Math.min(600000, Math.round(record.processingTimeMs))
            ),
          }
        : {}),
      ...(topSections.length > 0 ? { topSections } : {}),
      ...(record.ocrPages?.length ? { ocrPages: record.ocrPages.slice(0, 200) } : {}),
      ...(record.mixedOcrPages?.length
        ? { mixedOcrPages: record.mixedOcrPages.slice(0, 200) }
        : {}),
      ...(record.lowConfidencePages?.length
        ? { lowConfidencePages: record.lowConfidencePages.slice(0, 200) }
        : {}),
      ...(record.conflictPages?.length
        ? { conflictPages: record.conflictPages.slice(0, 200) }
        : {}),
      ...(record.failedPages?.length
        ? { failedPages: record.failedPages.slice(0, 200) }
        : {}),
      ...(record.imageOnlyPages?.length
        ? { imageOnlyPages: record.imageOnlyPages.slice(0, 200) }
        : {}),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    // First batch includes parent doc + first chunk of pages (atomic creation for Master Gate!)
    const CHUNK_SIZE = 200;
    const boundedPages = exportedPages.slice(0, 200);
    const firstBatch = writeBatch(db);
    firstBatch.set(docRef, payload);

    for (const p of boundedPages.slice(0, CHUNK_SIZE)) {
      const pageRef = doc(db, 'users', uid, 'documents', record.id, 'pages', String(p.pageNumber));
      firstBatch.set(pageRef, {
        ownerId: uid,
        documentId: record.id,
        pageNumber: Math.max(1, Math.min(2000, Math.round(p.pageNumber))),
        text: clampString(p.text, 120000),
        nativeText: clampString(p.nativeText, 120000),
        ocrText: clampString(p.ocrText, 120000),
        preview: clampString(p.preview, 240),
        charCount: Math.max(0, Math.min(500000, Math.round(p.charCount))),
        wordCount: Math.max(0, Math.min(100000, Math.round(p.wordCount))),
        detectedSections: (p.detectedSections ?? []).slice(0, 12).map((s) => s.slice(0, 100)),
        hasImages: Boolean(p.hasImages),
        needsOcr: Boolean(p.needsOcr),
        extractionMethod: p.extractionMethod,
        ocrUsed: Boolean(p.ocrUsed),
        ...(typeof p.ocrConfidence === 'number'
          ? { ocrConfidence: Math.max(0, Math.min(100, Math.round(p.ocrConfidence))) }
          : {}),
        lowOcrConfidence: Boolean(p.lowOcrConfidence),
        hasConflicts: Boolean(p.hasConflicts),
        tableCount: Math.max(0, Math.min(50, Math.round(p.tableCount))),
        createdAt: serverTimestamp(),
      });
    }

    await firstBatch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

export async function updateUserDocumentRecord(
  uid: string,
  record: DocumentRecord,
  exportedPages?: ExportedPagePayload[]
): Promise<void> {
  const docPath = `users/${uid}/documents/${record.id}`;
  const docRef = doc(db, 'users', uid, 'documents', record.id);

  try {
    const batch = writeBatch(db);
    const updatePayload: Record<string, unknown> = {
      filename: clampString(record.filename, 160),
      sizeBytes: Math.max(1, Math.min(20971520, Math.round(record.sizeBytes))),
      totalPages: Math.max(1, Math.min(2000, Math.round(record.totalPages))),
      totalWords: Math.max(0, Math.min(5000000, Math.round(record.totalWords))),
      totalChars: Math.max(0, Math.min(50000000, Math.round(record.totalChars))),
      hasPrivatePdf: Boolean(record.hasPrivatePdf),
      ocrNotice: clampString(record.ocrNotice, 1500),
      failedPages: (record.failedPages ?? []).slice(0, 200),
      ocrPages: (record.ocrPages ?? []).slice(0, 200),
      mixedOcrPages: (record.mixedOcrPages ?? []).slice(0, 200),
      lowConfidencePages: (record.lowConfidencePages ?? []).slice(0, 200),
      conflictPages: (record.conflictPages ?? []).slice(0, 200),
      imageOnlyPages: (record.imageOnlyPages ?? []).slice(0, 200),
      updatedAt: serverTimestamp(),
    };
    if (typeof record.ocrAverageConfidence === 'number') {
      updatePayload.ocrAverageConfidence = Math.max(
        0,
        Math.min(100, Math.round(record.ocrAverageConfidence))
      );
    }
    if (typeof record.processingTimeMs === 'number') {
      updatePayload.processingTimeMs = Math.max(
        0,
        Math.min(600000, Math.round(record.processingTimeMs))
      );
    }
    if (exportedPages) {
      updatePayload.topSections = buildTopSections(exportedPages);
    }
    batch.update(docRef, updatePayload);

    if (exportedPages) {
      const boundedPages = exportedPages.slice(0, 200);
      const incomingPageIds = new Set(boundedPages.map((p) => String(p.pageNumber)));
      const existingPagesSnap = await getDocs(
        query(
          collection(db, 'users', uid, 'documents', record.id, 'pages'),
          where('ownerId', '==', uid),
          limit(200)
        )
      );
      const existingPageIds = new Set(existingPagesSnap.docs.map((d) => d.id));

      for (const p of boundedPages) {
        const pageId = String(p.pageNumber);
        const pageRef = doc(db, 'users', uid, 'documents', record.id, 'pages', pageId);
        const mutableFields: Record<string, unknown> = {
          text: clampString(p.text, 120000),
          nativeText: clampString(p.nativeText, 120000),
          ocrText: clampString(p.ocrText, 120000),
          preview: clampString(p.preview, 240),
          charCount: Math.max(0, Math.min(500000, Math.round(p.charCount))),
          wordCount: Math.max(0, Math.min(100000, Math.round(p.wordCount))),
          detectedSections: (p.detectedSections ?? []).slice(0, 12).map((s) => s.slice(0, 100)),
          hasImages: Boolean(p.hasImages),
          needsOcr: Boolean(p.needsOcr),
          extractionMethod: p.extractionMethod,
          ocrUsed: Boolean(p.ocrUsed),
          ...(typeof p.ocrConfidence === 'number'
            ? { ocrConfidence: Math.max(0, Math.min(100, Math.round(p.ocrConfidence))) }
            : {}),
          lowOcrConfidence: Boolean(p.lowOcrConfidence),
          hasConflicts: Boolean(p.hasConflicts),
          tableCount: Math.max(0, Math.min(50, Math.round(p.tableCount))),
        };

        if (existingPageIds.has(pageId)) {
          batch.update(pageRef, mutableFields);
        } else {
          batch.set(pageRef, {
            ownerId: uid,
            documentId: record.id,
            pageNumber: Math.max(1, Math.min(2000, Math.round(p.pageNumber))),
            ...mutableFields,
            createdAt: serverTimestamp(),
          });
        }
      }

      for (const existingDoc of existingPagesSnap.docs) {
        if (!incomingPageIds.has(existingDoc.id)) {
          batch.delete(existingDoc.ref);
        }
      }
    }

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, docPath);
  }
}

export async function loadUserDocuments(uid: string): Promise<DocumentRecord[]> {
  const path = `users/${uid}/documents`;
  try {
    const q = query(
      collection(db, 'users', uid, 'documents'),
      where('ownerId', '==', uid),
      limit(50)
    );
    const snap = await getDocs(q);
    const docs: DocumentRecord[] = [];

    for (const d of snap.docs) {
      const data = d.data();
      const topSections = Array.isArray(data.topSections)
        ? (data.topSections as string[])
        : [];
      const summaryPages: DocumentPageSummary[] =
        Number(data.totalPages) > 0
          ? [
              {
                pageNumber: 1,
                charCount: Number(data.totalChars) || 0,
                wordCount: Number(data.totalWords) || 0,
                detectedSections: topSections.slice(0, 4),
                preview: '',
              },
            ]
          : [];

      docs.push({
        id: String(data.id || d.id),
        filename: String(data.filename || 'rulebook.pdf'),
        sizeBytes: Number(data.sizeBytes) || 0,
        uploadedAt: toIsoString(data.updatedAt || data.createdAt),
        totalPages: Number(data.totalPages) || 1,
        totalWords: Number(data.totalWords) || 0,
        totalChars: Number(data.totalChars) || 0,
        processingStatus: 'ready',
        pages: summaryPages,
        hasPrivatePdf: Boolean(data.hasPrivatePdf),
        ...(data.ocrNotice ? { ocrNotice: String(data.ocrNotice) } : {}),
        ...(typeof data.ocrAverageConfidence === 'number'
          ? { ocrAverageConfidence: data.ocrAverageConfidence }
          : {}),
        ...(typeof data.processingTimeMs === 'number'
          ? { processingTimeMs: data.processingTimeMs }
          : {}),
        ...(Array.isArray(data.ocrPages) && data.ocrPages.length > 0
          ? { ocrPages: data.ocrPages as number[] }
          : {}),
        ...(Array.isArray(data.mixedOcrPages) && data.mixedOcrPages.length > 0
          ? { mixedOcrPages: data.mixedOcrPages as number[] }
          : {}),
        ...(Array.isArray(data.lowConfidencePages) && data.lowConfidencePages.length > 0
          ? { lowConfidencePages: data.lowConfidencePages as number[] }
          : {}),
        ...(Array.isArray(data.conflictPages) && data.conflictPages.length > 0
          ? { conflictPages: data.conflictPages as number[] }
          : {}),
        ...(Array.isArray(data.failedPages) && data.failedPages.length > 0
          ? { failedPages: data.failedPages as number[] }
          : {}),
        ...(Array.isArray(data.imageOnlyPages) && data.imageOnlyPages.length > 0
          ? { imageOnlyPages: data.imageOnlyPages as number[] }
          : {}),
      });
    }

    return docs.sort(
      (a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime()
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function loadUserDocumentPages(
  uid: string,
  documentId: string
): Promise<ExportedPagePayload[]> {
  const path = `users/${uid}/documents/${documentId}/pages`;
  try {
    const q = query(
      collection(db, 'users', uid, 'documents', documentId, 'pages'),
      where('ownerId', '==', uid),
      limit(200)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          pageNumber: Number(data.pageNumber) || Number(d.id) || 1,
          text: String(data.text || ''),
          nativeText: String(data.nativeText || ''),
          ocrText: String(data.ocrText || ''),
          preview: String(data.preview || ''),
          charCount: Number(data.charCount) || 0,
          wordCount: Number(data.wordCount) || 0,
          detectedSections: Array.isArray(data.detectedSections)
            ? (data.detectedSections as string[])
            : [],
          hasImages: Boolean(data.hasImages),
          needsOcr: Boolean(data.needsOcr),
          extractionMethod: (data.extractionMethod as ExtractionMethod) || 'text',
          ocrUsed: Boolean(data.ocrUsed),
          ...(typeof data.ocrConfidence === 'number'
            ? { ocrConfidence: data.ocrConfidence }
            : {}),
          lowOcrConfidence: Boolean(data.lowOcrConfidence),
          hasConflicts: Boolean(data.hasConflicts),
          tableCount: Number(data.tableCount) || 0,
        };
      })
      .sort((a, b) => a.pageNumber - b.pageNumber);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

function splitMarkdownPipeRow(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|') || trimmed.length < 3) {
    return null;
  }
  const inner = trimmed.slice(1, -1);
  const cells = inner.split('|').map((c) => c.trim());
  return cells.length >= 2 ? cells : null;
}

function isMarkdownSeparatorRow(cells: string[]): boolean {
  return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

export function parseMarkdownTablesFromText(
  text: string,
  source: 'text' | 'ocr'
): ExtractedTable[] {
  if (!text || !text.includes('|')) return [];
  const lines = text.split(/\r?\n/);
  const tables: ExtractedTable[] = [];

  let i = 0;
  while (i < lines.length && tables.length < 50) {
    const firstCells = splitMarkdownPipeRow(lines[i]);
    if (!firstCells) {
      i++;
      continue;
    }

    const block: string[][] = [firstCells];
    let j = i + 1;
    while (j < lines.length) {
      const rowCells = splitMarkdownPipeRow(lines[j]);
      if (!rowCells) break;
      block.push(rowCells);
      j++;
    }

    if (block.length >= 2) {
      const hasHeaderRow = block.length >= 3 && isMarkdownSeparatorRow(block[1]);
      const colCount = Math.max(...block.map((r) => r.length));
      const padRow = (r: string[]) =>
        Array.from({ length: colCount }, (_, idx) => r[idx] ?? '');

      if (hasHeaderRow) {
        const headers = padRow(block[0]).map((h, idx) => h || `Column ${idx + 1}`);
        const rows = block.slice(2).filter((r) => !isMarkdownSeparatorRow(r)).map(padRow);
        if (rows.length > 0) {
          tables.push({ headers, rows, source, hasHeaderRow: true });
        }
      } else {
        const rows = block.filter((r) => !isMarkdownSeparatorRow(r)).map(padRow);
        if (rows.length >= 2) {
          const headers = Array.from({ length: colCount }, (_, idx) => `Column ${idx + 1}`);
          tables.push({ headers, rows, source, hasHeaderRow: false });
        }
      }
    }

    i = j;
  }

  return tables;
}

export function buildDocumentPageFromCloudPayload(params: {
  documentId: string;
  filename: string;
  totalPages: number;
  page: ExportedPagePayload;
}): DocumentPageContent {
  const { documentId, filename, totalPages, page } = params;
  const tableSource: 'text' | 'ocr' = page.extractionMethod === 'ocr' ? 'ocr' : 'text';
  const reconstructedTables =
    page.tableCount > 0 || page.text.includes('| --- |')
      ? parseMarkdownTablesFromText(
          page.text || page.nativeText || page.ocrText || '',
          tableSource
        )
      : [];

  return {
    documentId,
    filename,
    totalPages: Math.max(totalPages, page.pageNumber),
    pageNumber: page.pageNumber,
    text: page.text,
    detectedSections: page.detectedSections ?? [],
    hasImages: Boolean(page.hasImages),
    needsOcr: Boolean(page.needsOcr),
    extractionMethod: page.extractionMethod,
    ocrUsed: Boolean(page.ocrUsed),
    ...(typeof page.ocrConfidence === 'number' ? { ocrConfidence: page.ocrConfidence } : {}),
    ...(page.lowOcrConfidence ? { lowOcrConfidence: true } : {}),
    ...(page.nativeText ? { nativeText: page.nativeText } : {}),
    ...(page.ocrText ? { ocrText: page.ocrText } : {}),
    ...(reconstructedTables.length > 0 ? { tables: reconstructedTables } : {}),
    ...(page.hasConflicts ? { hasConflicts: true } : {}),
    hasPreviewImage: false,
  };
}

export async function saveUserChatMessage(
  uid: string,
  msg: ChatMessage
): Promise<void> {
  const path = `users/${uid}/documents/${msg.documentId}/messages/${msg.id}`;
  try {
    const ref = doc(db, 'users', uid, 'documents', msg.documentId, 'messages', msg.id);
    const assistant = msg.assistantData;
    const payload: Record<string, unknown> = {
      id: msg.id,
      ownerId: uid,
      documentId: msg.documentId,
      documentFilename: clampString(msg.documentFilename, 160),
      role: msg.role,
      content: clampString(msg.content, 12000),
      ...(msg.error ? { error: clampString(msg.error, 1000) } : {}),
      ...(assistant
        ? {
            verificationStatus: assistant.verification.status,
            matchedPages: assistant.verification.matchedPages.slice(0, 50),
            foundInDocument: Boolean(assistant.foundInDocument),
            verificationReason: clampString(assistant.verification.reason, 1000),
            directFacts: (assistant.directFacts ?? [])
              .slice(0, 20)
              .map((f) => clampString(f, 500)),
            interpretation: clampString(assistant.interpretation, 4000),
            ambiguityNote: clampString(assistant.ambiguityNote, 1000),
            citations: (assistant.verification.citations ?? []).slice(0, 20).map((c) => ({
              pageNumber: c.pageNumber,
              claimedPageNumber: c.claimedPageNumber,
              pageCorrected: Boolean(c.pageCorrected),
              section: clampString(c.section, 160),
              quote: clampString(c.quote, 800),
              sourceExcerpt: clampString(c.sourceExcerpt, 800),
              matchType: c.matchType,
              matchScore: c.matchScore,
              ...(c.extractionMethod ? { extractionMethod: c.extractionMethod } : {}),
              ...(typeof c.ocrUsed === 'boolean' ? { ocrUsed: c.ocrUsed } : {}),
              ...(typeof c.ocrConfidence === 'number'
                ? { ocrConfidence: c.ocrConfidence }
                : {}),
              ...(typeof c.lowOcrConfidence === 'boolean'
                ? { lowOcrConfidence: c.lowOcrConfidence }
                : {}),
              ...(typeof c.hasConflicts === 'boolean'
                ? { hasConflicts: c.hasConflicts }
                : {}),
            })),
            hasConflicts: Boolean(assistant.verification.hasConflicts),
          }
        : {}),
      createdAt: serverTimestamp(),
    };
    await setDoc(ref, payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function loadUserChatMessages(
  uid: string,
  documentId: string
): Promise<ChatMessage[]> {
  const path = `users/${uid}/documents/${documentId}/messages`;
  try {
    const q = query(
      collection(db, 'users', uid, 'documents', documentId, 'messages'),
      where('ownerId', '==', uid),
      limit(150)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        const timestamp = toIsoString(data.createdAt);
        const msg: ChatMessage = {
          id: String(data.id || d.id),
          role: data.role === 'user' ? 'user' : 'assistant',
          content: String(data.content || ''),
          timestamp,
          documentId: String(data.documentId || documentId),
          documentFilename: String(data.documentFilename || 'rulebook.pdf'),
          ...(data.error ? { error: String(data.error) } : {}),
        };

        if (data.role === 'assistant' && data.verificationStatus) {
          const citations = Array.isArray(data.citations)
            ? (data.citations as VerifiedCitation[])
            : [];
          const matchedPages = Array.isArray(data.matchedPages)
            ? (data.matchedPages as number[])
            : [];
          msg.assistantData = {
            answer: msg.content,
            directFacts: Array.isArray(data.directFacts)
              ? (data.directFacts as string[])
              : [],
            interpretation: String(data.interpretation || ''),
            foundInDocument: Boolean(data.foundInDocument),
            ambiguityNote: String(data.ambiguityNote || ''),
            verification: {
              status: data.verificationStatus as VerificationStatus,
              reason: String(data.verificationReason || ''),
              documentId: msg.documentId,
              documentFilename: msg.documentFilename,
              matchedCitationsCount: citations.filter((c) => c.matchType !== 'unmatched')
                .length,
              totalCitationsCount: citations.length,
              matchedPages,
              citations,
              validatedAt: timestamp,
              hasConflicts: Boolean(data.hasConflicts),
            },
          };
        }
        return msg;
      })
      .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function clearUserDocumentMessages(
  uid: string,
  documentId: string
): Promise<void> {
  const path = `users/${uid}/documents/${documentId}/messages`;
  try {
    const q = query(
      collection(db, 'users', uid, 'documents', documentId, 'messages'),
      where('ownerId', '==', uid),
      limit(200)
    );
    const snap = await getDocs(q);
    if (snap.empty) return;
    const batch = writeBatch(db);
    for (const d of snap.docs) {
      batch.delete(d.ref);
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function saveUserHistoryEntry(
  uid: string,
  entry: HistoryEntry
): Promise<void> {
  const path = `users/${uid}/history/${entry.id}`;
  try {
    await setDoc(doc(db, 'users', uid, 'history', entry.id), {
      id: entry.id,
      ownerId: uid,
      documentId: entry.documentId,
      documentFilename: clampString(entry.documentFilename, 160),
      question: clampString(entry.question, 2000),
      answer: clampString(entry.answer, 12000),
      verificationStatus: entry.verificationStatus,
      matchedPages: (entry.matchedPages ?? []).slice(0, 50),
      foundInDocument: Boolean(entry.foundInDocument),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function loadUserHistoryEntries(uid: string): Promise<HistoryEntry[]> {
  const path = `users/${uid}/history`;
  try {
    const q = query(
      collection(db, 'users', uid, 'history'),
      where('ownerId', '==', uid),
      limit(100)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: String(data.id || d.id),
          documentId: String(data.documentId || ''),
          documentFilename: String(data.documentFilename || 'rulebook.pdf'),
          question: String(data.question || ''),
          answer: String(data.answer || ''),
          verificationStatus: data.verificationStatus as VerificationStatus,
          matchedPages: Array.isArray(data.matchedPages)
            ? (data.matchedPages as number[])
            : [],
          timestamp: toIsoString(data.createdAt),
          foundInDocument: Boolean(data.foundInDocument),
        };
      })
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function deleteUserHistoryEntry(
  uid: string,
  entryId: string
): Promise<void> {
  const path = `users/${uid}/history/${entryId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'history', entryId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function clearAllUserHistory(uid: string): Promise<void> {
  const path = `users/${uid}/history`;
  try {
    const q = query(
      collection(db, 'users', uid, 'history'),
      where('ownerId', '==', uid),
      limit(200)
    );
    const snap = await getDocs(q);
    if (snap.empty) return;
    const batch = writeBatch(db);
    for (const d of snap.docs) {
      batch.delete(d.ref);
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

const VALID_INSIGHT_CATEGORIES = new Set<SuggestedQuestionCategory>([
  'Schedule',
  'Rules',
  'Deadlines',
  'Registration',
  'Eligibility',
  'Venue',
  'General',
]);

function normalizeCaution(val: unknown): InsightCaution | undefined {
  return val === 'low_ocr' || val === 'conflict' ? val : undefined;
}

function sanitizePageNum(val: unknown): number {
  const num = typeof val === 'number' && Number.isFinite(val) ? Math.round(val) : 1;
  return Math.max(1, Math.min(2000, num));
}

function sanitizeKeyPointItem(item: InsightCitationItem): InsightCitationItem {
  const caution = normalizeCaution(item.caution);
  const supportingQuote =
    typeof item.supportingQuote === 'string' && item.supportingQuote.trim()
      ? clampString(item.supportingQuote.trim(), 360)
      : undefined;
  return {
    text: clampString(String(item.text || '').trim(), 320),
    pageNumber: sanitizePageNum(item.pageNumber),
    ...(supportingQuote ? { supportingQuote } : {}),
    ...(caution ? { caution } : {}),
  };
}

function sanitizeEventInfoItem(item: EventInfoItem): EventInfoItem {
  const caution = normalizeCaution(item.caution);
  const supportingQuote =
    typeof item.supportingQuote === 'string' && item.supportingQuote.trim()
      ? clampString(item.supportingQuote.trim(), 360)
      : undefined;
  return {
    label: clampString(String(item.label || 'Detail').trim() || 'Detail', 80),
    value: clampString(String(item.value || '').trim(), 320),
    pageNumber: sanitizePageNum(item.pageNumber),
    ...(supportingQuote ? { supportingQuote } : {}),
    ...(caution ? { caution } : {}),
  };
}

function sanitizeSuggestedQuestion(item: SuggestedQuestion): SuggestedQuestion {
  const category = VALID_INSIGHT_CATEGORIES.has(item.category)
    ? item.category
    : 'General';
  const pageNumber =
    typeof item.pageNumber === 'number' && Number.isFinite(item.pageNumber)
      ? sanitizePageNum(item.pageNumber)
      : undefined;
  return {
    question: clampString(String(item.question || '').trim(), 180),
    category,
    ...(pageNumber ? { pageNumber } : {}),
  };
}

function parseKeyPointList(raw: unknown): InsightCitationItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .slice(0, 6)
    .map((item) =>
      sanitizeKeyPointItem({
        text: String(item.text || ''),
        pageNumber: Number(item.pageNumber) || 1,
        ...(typeof item.supportingQuote === 'string'
          ? { supportingQuote: item.supportingQuote }
          : {}),
        ...(normalizeCaution(item.caution) ? { caution: normalizeCaution(item.caution) } : {}),
      })
    );
}

function parseEventInfoList(raw: unknown): EventInfoItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .slice(0, 8)
    .map((item) =>
      sanitizeEventInfoItem({
        label: String(item.label || 'Detail'),
        value: String(item.value || ''),
        pageNumber: Number(item.pageNumber) || 1,
        ...(typeof item.supportingQuote === 'string'
          ? { supportingQuote: item.supportingQuote }
          : {}),
        ...(normalizeCaution(item.caution) ? { caution: normalizeCaution(item.caution) } : {}),
      })
    );
}

function parseSuggestedQuestionsList(raw: unknown): SuggestedQuestion[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item) =>
      sanitizeSuggestedQuestion({
        question: String(item.question || ''),
        category: String(item.category || 'General') as SuggestedQuestionCategory,
        ...(typeof item.pageNumber === 'number' ? { pageNumber: item.pageNumber } : {}),
      })
    )
    .filter((q) => q.question.length >= 1)
    .slice(0, 8);
}

export function buildInsightsMutableFields(insights: DocumentInsights): {
  filename: string;
  summary: DocumentInsights['summary'];
  eventInfo: DocumentInsights['eventInfo'];
  suggestedQuestions: DocumentInsights['suggestedQuestions'];
  meta: DocumentInsights['meta'];
} {
  const filename = clampString(insights.filename.trim() || 'rulebook.pdf', 160);
  return {
    filename,
    summary: {
      title: clampString(insights.summary?.title || '', 140),
      purpose: clampString(insights.summary?.purpose || '', 320),
      overview: clampString(insights.summary?.overview || '', 900),
      keyPoints: (insights.summary?.keyPoints ?? []).slice(0, 6).map(sanitizeKeyPointItem),
    },
    eventInfo: {
      dates: (insights.eventInfo?.dates ?? []).slice(0, 8).map(sanitizeEventInfoItem),
      deadlines: (insights.eventInfo?.deadlines ?? []).slice(0, 8).map(sanitizeEventInfoItem),
      venue: (insights.eventInfo?.venue ?? []).slice(0, 8).map(sanitizeEventInfoItem),
      timings: (insights.eventInfo?.timings ?? []).slice(0, 8).map(sanitizeEventInfoItem),
      dressCode: (insights.eventInfo?.dressCode ?? []).slice(0, 8).map(sanitizeEventInfoItem),
      eligibilityOrFees: (insights.eventInfo?.eligibilityOrFees ?? [])
        .slice(0, 8)
        .map(sanitizeEventInfoItem),
      importantInstructions: (insights.eventInfo?.importantInstructions ?? [])
        .slice(0, 8)
        .map(sanitizeEventInfoItem),
    },
    suggestedQuestions: (insights.suggestedQuestions ?? [])
      .map(sanitizeSuggestedQuestion)
      .filter((q) => q.question.length >= 1)
      .slice(0, 8),
    meta: {
      generatedAt: clampString(
        insights.meta?.generatedAt || new Date().toISOString(),
        64
      ),
      sourcePageCount: sanitizePageNum(insights.meta?.sourcePageCount),
      truncated: Boolean(insights.meta?.truncated),
      hasLowOcrCaution: Boolean(insights.meta?.hasLowOcrCaution),
      hasConflictCaution: Boolean(insights.meta?.hasConflictCaution),
      model: clampString(insights.meta?.model || 'gemini', 120),
    },
  };
}

export async function saveUserDocumentInsights(
  uid: string,
  insights: DocumentInsights
): Promise<void> {
  const path = `users/${uid}/documents/${insights.documentId}/meta/insights`;
  const ref = doc(db, 'users', uid, 'documents', insights.documentId, 'meta', 'insights');

  try {
    const mutable = buildInsightsMutableFields(insights);
    const existing = await getDoc(ref);

    if (!existing.exists()) {
      await setDoc(ref, {
        ownerId: uid,
        documentId: insights.documentId,
        ...mutable,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        ...mutable,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function loadUserDocumentInsights(
  uid: string,
  documentId: string
): Promise<DocumentInsights | null> {
  const path = `users/${uid}/documents/${documentId}/meta/insights`;
  const ref = doc(db, 'users', uid, 'documents', documentId, 'meta', 'insights');

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) return null;

    const data = snap.data();
    const rawSummary =
      data.summary && typeof data.summary === 'object'
        ? (data.summary as Record<string, unknown>)
        : {};
    const rawEventInfo =
      data.eventInfo && typeof data.eventInfo === 'object'
        ? (data.eventInfo as Record<string, unknown>)
        : {};
    const rawMeta =
      data.meta && typeof data.meta === 'object'
        ? (data.meta as Record<string, unknown>)
        : {};

    return {
      documentId: String(data.documentId || documentId),
      filename: String(data.filename || 'rulebook.pdf'),
      summary: {
        title: String(rawSummary.title || ''),
        purpose: String(rawSummary.purpose || ''),
        overview: String(rawSummary.overview || ''),
        keyPoints: parseKeyPointList(rawSummary.keyPoints),
      },
      eventInfo: {
        dates: parseEventInfoList(rawEventInfo.dates),
        deadlines: parseEventInfoList(rawEventInfo.deadlines),
        venue: parseEventInfoList(rawEventInfo.venue),
        timings: parseEventInfoList(rawEventInfo.timings),
        dressCode: parseEventInfoList(rawEventInfo.dressCode),
        eligibilityOrFees: parseEventInfoList(rawEventInfo.eligibilityOrFees),
        importantInstructions: parseEventInfoList(rawEventInfo.importantInstructions),
      },
      suggestedQuestions: parseSuggestedQuestionsList(data.suggestedQuestions),
      meta: {
        generatedAt: toIsoString(rawMeta.generatedAt || data.updatedAt || data.createdAt),
        sourcePageCount: sanitizePageNum(rawMeta.sourcePageCount),
        truncated: Boolean(rawMeta.truncated),
        hasLowOcrCaution: Boolean(rawMeta.hasLowOcrCaution),
        hasConflictCaution: Boolean(rawMeta.hasConflictCaution),
        model: String(rawMeta.model || 'gemini'),
      },
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function deleteUserDocumentInsights(
  uid: string,
  documentId: string
): Promise<void> {
  const path = `users/${uid}/documents/${documentId}/meta/insights`;
  const ref = doc(db, 'users', uid, 'documents', documentId, 'meta', 'insights');

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) return;
    await deleteDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function deleteUserDocumentCascade(
  uid: string,
  documentId: string
): Promise<void> {
  const docPath = `users/${uid}/documents/${documentId}`;
  try {
    const insightsRef = doc(db, 'users', uid, 'documents', documentId, 'meta', 'insights');
    const [pagesSnap, msgsSnap, histSnap, insightsSnap] = await Promise.all([
      getDocs(
        query(
          collection(db, 'users', uid, 'documents', documentId, 'pages'),
          where('ownerId', '==', uid),
          limit(200)
        )
      ),
      getDocs(
        query(
          collection(db, 'users', uid, 'documents', documentId, 'messages'),
          where('ownerId', '==', uid),
          limit(200)
        )
      ),
      getDocs(
        query(
          collection(db, 'users', uid, 'history'),
          where('ownerId', '==', uid),
          where('documentId', '==', documentId),
          limit(100)
        )
      ),
      getDoc(insightsRef),
    ]);

    const refsToDelete = [
      ...pagesSnap.docs.map((d) => d.ref),
      ...msgsSnap.docs.map((d) => d.ref),
      ...histSnap.docs.map((d) => d.ref),
      ...(insightsSnap.exists() ? [insightsRef] : []),
      doc(db, 'users', uid, 'documents', documentId),
    ];

    for (let i = 0; i < refsToDelete.length; i += 400) {
      const batch = writeBatch(db);
      for (const ref of refsToDelete.slice(i, i + 400)) {
        batch.delete(ref);
      }
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}
