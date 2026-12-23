import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { CheckCircle2, Info, Loader2, X } from 'lucide-react';
import { AboutView } from './components/AboutView';
import { AssistantView } from './components/AssistantView';
import { DashboardView } from './components/DashboardView';
import { DocumentsView } from './components/DocumentsView';
import { HistoryView } from './components/HistoryView';
import { PageInspectorModal } from './components/PageInspectorModal';
import { MobileTopBar, Sidebar, TopWorkspaceBar } from './components/Sidebar';
import { WelcomeScreen } from './components/WelcomeScreen';
import {
  ApiError,
  askAssistant,
  clearGuestSessionId,
  deleteDocument,
  exportDocumentPagesForCloud,
  fetchDocumentInsights,
  fetchDocuments,
  isFollowUpQuestion,
  normalizeQuestionKey,
  setApiAuthTokenProvider,
} from './lib/api';
import {
  clearAllUserHistory,
  clearUserDocumentMessages,
  deleteUserDocumentCascade,
  deleteUserDocumentInsights,
  deleteUserHistoryEntry,
  loadUserChatMessages,
  loadUserDocumentInsights,
  loadUserDocumentPages,
  loadUserDocuments,
  loadUserHistoryEntries,
  saveUserChatMessage,
  saveUserDocumentInsights,
  saveUserDocumentWithPages,
  saveUserHistoryEntry,
  updateUserDocumentRecord,
  upsertUserProfile,
  type ExportedPagePayload,
} from './lib/cloudStore';
import { auth, googleProvider } from './lib/firebase';
import type {
  AuthMode,
  ChatMessage,
  DocumentInsights,
  DocumentRecord,
  HistoryEntry,
  NavSection,
} from './types/festora';

interface ToastState {
  id: number;
  message: string;
  tone: 'success' | 'info' | 'error';
}

interface InspectorState {
  open: boolean;
  documentId: string | null;
  filename: string;
  pageNumber: number;
  totalPages: number;
  highlightQuote?: string;
  fallbackExcerpt?: string;
}

function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function friendlyAuthError(err: unknown): string {
  const code = (err as { code?: string })?.code || '';
  switch (code) {
    case 'auth/popup-closed-by-user':
      return 'Google sign-in was cancelled before finishing.';
    case 'auth/popup-blocked':
      return 'Your browser blocked the sign-in popup. Please allow popups for this site and try again.';
    case 'auth/network-request-failed':
      return 'Network error during Google sign-in. Please check your connection and try again.';
    default:
      return 'Unable to complete Google sign-in right now. You can try again or continue as Guest.';
  }
}

export default function App() {
  // Dual-access auth state (authReady prevents flashing the wrong screen)
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [guestAccepted, setGuestAccepted] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const authMode: AuthMode = firebaseUser ? 'user' : 'guest';
  const showWelcome = authReady && !firebaseUser && !guestAccepted;

  const [activeSection, setActiveSection] = useState<NavSection>('dashboard');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [activeDocumentId, setActiveDocumentId] = useState<string | null>(null);
  const [conversations, setConversations] = useState<Record<string, ChatMessage[]>>({});
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [isAsking, setIsAsking] = useState(false);

  const [insightsByDocId, setInsightsByDocId] = useState<Record<string, DocumentInsights>>({});
  const [insightsLoadingByDocId, setInsightsLoadingByDocId] = useState<Record<string, boolean>>({});
  const [insightsErrorByDocId, setInsightsErrorByDocId] = useState<Record<string, string | null>>({});

  // Per-session caches for signed-in users' loaded pages, messages & insights
  const activeUidRef = useRef<string | null>(null);
  const loadedMsgDocIdsRef = useRef<Set<string>>(new Set());
  const loadedInsightsDocIdsRef = useRef<Set<string>>(new Set());
  const cachedPagesRef = useRef<Map<string, ExportedPagePayload[]>>(new Map());
  const insightsInFlightRef = useRef<Set<string>>(new Set());
  const attemptedInsightsRef = useRef<Set<string>>(new Set());
  const savingDocPromisesRef = useRef<Map<string, Promise<boolean>>>(new Map());
  const insightsByDocIdRef = useRef<Record<string, DocumentInsights>>({});
  const conversationsRef = useRef<Record<string, ChatMessage[]>>({});
  const isAskingRef = useRef(false);
  const geminiQuotaRef = useRef<{
    blockedUntilMs: number;
    message: string;
    isDailyQuota: boolean;
  } | null>(null);

  useEffect(() => {
    insightsByDocIdRef.current = insightsByDocId;
  }, [insightsByDocId]);

  useEffect(() => {
    conversationsRef.current = conversations;
  }, [conversations]);

  const [inspector, setInspector] = useState<InspectorState>({
    open: false,
    documentId: null,
    filename: '',
    pageNumber: 1,
    totalPages: 1,
  });

  const [toast, setToast] = useState<ToastState | null>(null);

  const showToast = useCallback(
    (message: string, tone: ToastState['tone'] = 'info') => {
      const id = Date.now();
      setToast({ id, message, tone });
      window.setTimeout(() => {
        setToast((curr) => (curr && curr.id === id ? null : curr));
      }, 3600);
    },
    []
  );

  // Reset all in-memory state cleanly when switching between accounts or signing out
  const resetWorkspaceState = useCallback(() => {
    setDocuments([]);
    setActiveDocumentId(null);
    setConversations({});
    setHistory([]);
    setInsightsByDocId({});
    setInsightsLoadingByDocId({});
    setInsightsErrorByDocId({});
    loadedMsgDocIdsRef.current.clear();
    loadedInsightsDocIdsRef.current.clear();
    cachedPagesRef.current.clear();
    insightsInFlightRef.current.clear();
    attemptedInsightsRef.current.clear();
    savingDocPromisesRef.current.clear();
    insightsByDocIdRef.current = {};
    conversationsRef.current = {};
    isAskingRef.current = false;
    setInspector({
      open: false,
      documentId: null,
      filename: '',
      pageNumber: 1,
      totalPages: 1,
    });
  }, []);

  // Subscribe to Firebase Auth state changes
  useEffect(() => {
    let active = true;
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (!active) return;
      setAuthError(null);
      if (user) {
        activeUidRef.current = user.uid;
        setApiAuthTokenProvider(() => user.getIdToken());
        setFirebaseUser(user);
        setGuestAccepted(false);
        resetWorkspaceState();
        try {
          await user.getIdToken();
          if (
            !active ||
            activeUidRef.current !== user.uid ||
            auth.currentUser?.uid !== user.uid
          ) {
            return;
          }
          await upsertUserProfile(user);
          if (
            !active ||
            activeUidRef.current !== user.uid ||
            auth.currentUser?.uid !== user.uid
          ) {
            return;
          }
          const [savedDocs, savedHistory] = await Promise.all([
            loadUserDocuments(user.uid),
            loadUserHistoryEntries(user.uid),
          ]);
          if (
            !active ||
            activeUidRef.current !== user.uid ||
            auth.currentUser?.uid !== user.uid
          ) {
            return;
          }
          setDocuments(savedDocs);
          setHistory(savedHistory);
          if (savedDocs.length > 0) {
            setActiveDocumentId(savedDocs[0].id);
          }
        } catch {
          if (
            !active ||
            activeUidRef.current !== user.uid ||
            auth.currentUser?.uid !== user.uid
          ) {
            return;
          }
          showToast('Signed in, but could not load some saved data from the cloud.', 'error');
        }
      } else {
        activeUidRef.current = null;
        setApiAuthTokenProvider(null);
        setFirebaseUser(null);
        resetWorkspaceState();
      }
      if (active) setAuthReady(true);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [resetWorkspaceState, showToast]);

  // Load ephemeral guest session documents once Guest mode is chosen
  useEffect(() => {
    if (!authReady || firebaseUser || !guestAccepted) return;
    let cancelled = false;
    fetchDocuments()
      .then((docs) => {
        if (cancelled) return;
        setDocuments(docs);
        if (docs.length > 0) {
          setActiveDocumentId((prev) => prev ?? docs[0].id);
        }
      })
      .catch(() => {
        // Silent on initial load
      });
    return () => {
      cancelled = true;
    };
  }, [authReady, firebaseUser, guestAccepted]);

  // Lazily load saved chat messages for the active document when signed in with Google
  useEffect(() => {
    if (!firebaseUser || !activeDocumentId) return;
    if (loadedMsgDocIdsRef.current.has(activeDocumentId)) return;
    loadedMsgDocIdsRef.current.add(activeDocumentId);

    const uid = firebaseUser.uid;
    const docId = activeDocumentId;
    loadUserChatMessages(uid, docId)
      .then((savedMsgs) => {
        setConversations((prev) => {
          if (prev[docId]?.length) return prev;
          return { ...prev, [docId]: savedMsgs };
        });
      })
      .catch(() => {
        loadedMsgDocIdsRef.current.delete(docId);
      });
  }, [firebaseUser, activeDocumentId]);

  // Auto-collapse sidebar gracefully on tablet widths (768px - 1023px)
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px) and (max-width: 1023px)');
    if (mq.matches) {
      setSidebarCollapsed(true);
    }
    const handleChange = (e: MediaQueryListEvent) => {
      if (e.matches) setSidebarCollapsed(true);
    };
    mq.addEventListener('change', handleChange);
    return () => mq.removeEventListener('change', handleChange);
  }, []);

  const handleSignInGoogle = useCallback(async () => {
    if (signingIn) return;
    setSigningIn(true);
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
      showToast('Signed in with Google. Your library is private and saved.', 'success');
    } catch (err) {
      const msg = friendlyAuthError(err);
      setAuthError(msg);
      showToast(msg, 'error');
    } finally {
      setSigningIn(false);
    }
  }, [signingIn, showToast]);

  const handleSignOut = useCallback(async () => {
    // Invalidate in-flight session requests before clearing Firebase auth state.
    activeUidRef.current = null;
    try {
      await signOut(auth);
      setApiAuthTokenProvider(null);
      clearGuestSessionId();
      resetWorkspaceState();
      setGuestAccepted(false);
      setActiveSection('dashboard');
      showToast('Signed out safely.', 'info');
    } catch {
      activeUidRef.current = auth.currentUser?.uid ?? null;
      showToast('Could not sign out right now. Please try again.', 'error');
    }
  }, [resetWorkspaceState, showToast]);

  const handleContinueGuest = useCallback(() => {
    setAuthError(null);
    setGuestAccepted(true);
    showToast('Guest mode active — documents and chats are temporary.', 'info');
  }, [showToast]);

  const activeDocument = useMemo(
    () => documents.find((d) => d.id === activeDocumentId) ?? documents[0] ?? null,
    [documents, activeDocumentId]
  );

  const activeMessages = activeDocument
    ? conversations[activeDocument.id] ?? []
    : [];

  const verifiedAnswersCount = useMemo(
    () => history.filter((h) => h.verificationStatus === 'Verified').length,
    [history]
  );

  const recordQuotaError = useCallback((err: unknown) => {
    if (err instanceof ApiError && (err.status === 429 || err.isDailyQuota)) {
      const fallbackMs = err.isDailyQuota ? 5 * 60 * 1000 : 60 * 1000;
      const delayMs =
        typeof err.retryAfterSeconds === 'number' && err.retryAfterSeconds > 0
          ? err.retryAfterSeconds * 1000
          : fallbackMs;
      geminiQuotaRef.current = {
        blockedUntilMs: Date.now() + delayMs,
        message: err.message,
        isDailyQuota: Boolean(err.isDailyQuota),
      };
    }
  }, []);

  const getActiveQuotaMessage = useCallback((): string | null => {
    const quota = geminiQuotaRef.current;
    if (!quota) return null;
    if (Date.now() >= quota.blockedUntilMs) {
      geminiQuotaRef.current = null;
      return null;
    }
    return quota.message;
  }, []);

  const isValidInsightsObject = (
    value: DocumentInsights | undefined,
    docId: string
  ): value is DocumentInsights => {
    if (!value || value.documentId !== docId) return false;
    return Boolean(
      value.summary?.overview?.trim() ||
        value.summary?.keyPoints?.length ||
        value.suggestedQuestions?.length
    );
  };

  const requestDocumentInsights = useCallback(
    (
      doc: DocumentRecord,
      forceRegenerate = false,
      options?: { cacheOnly?: boolean }
    ) => {
      const cacheOnly = Boolean(options?.cacheOnly);
      if (insightsInFlightRef.current.has(doc.id)) return;
      if (!forceRegenerate && isValidInsightsObject(insightsByDocIdRef.current[doc.id], doc.id)) {
        return;
      }

      const requestUid = firebaseUser?.uid ?? null;

      // In cacheOnly mode, only signed-in users have cross-session Firestore insights to hydrate;
      // guests stay strictly session-only and never auto-trigger Gemini.
      if (cacheOnly) {
        if (!requestUid || loadedInsightsDocIdsRef.current.has(doc.id)) return;
        loadedInsightsDocIdsRef.current.add(doc.id);
        insightsInFlightRef.current.add(doc.id);
        void (async () => {
          try {
            const savedInsights = await loadUserDocumentInsights(requestUid, doc.id);
            if (activeUidRef.current !== requestUid) return;
            if (savedInsights && isValidInsightsObject(savedInsights, doc.id)) {
              setInsightsByDocId((prev) => ({ ...prev, [doc.id]: savedInsights }));
            }
          } catch {
            loadedInsightsDocIdsRef.current.delete(doc.id);
          } finally {
            insightsInFlightRef.current.delete(doc.id);
          }
        })();
        return;
      }

      // Refuse repeated calls while a rate-limit / daily quota cooldown is active
      const activeQuotaMsg = getActiveQuotaMessage();
      if (activeQuotaMsg) {
        setInsightsErrorByDocId((prev) => ({ ...prev, [doc.id]: activeQuotaMsg }));
        showToast(activeQuotaMsg, 'info');
        return;
      }

      insightsInFlightRef.current.add(doc.id);
      attemptedInsightsRef.current.add(doc.id);
      setInsightsLoadingByDocId((prev) => ({ ...prev, [doc.id]: true }));
      setInsightsErrorByDocId((prev) => ({ ...prev, [doc.id]: null }));

      void (async () => {
        try {
          // For signed-in Google users, hydrate persisted insights from Firestore first
          // so refreshes and re-logins restore immediately with zero extra Gemini call.
          if (requestUid && !forceRegenerate && !loadedInsightsDocIdsRef.current.has(doc.id)) {
            loadedInsightsDocIdsRef.current.add(doc.id);
            try {
              const savedInsights = await loadUserDocumentInsights(requestUid, doc.id);
              if (activeUidRef.current !== requestUid) return;
              if (savedInsights && isValidInsightsObject(savedInsights, doc.id)) {
                setInsightsByDocId((prev) => ({ ...prev, [doc.id]: savedInsights }));
                return;
              }
            } catch {
              // Proceed to server cache / Gemini only if cloud lookup is temporarily unavailable
              loadedInsightsDocIdsRef.current.delete(doc.id);
            }
          }

          let fallbackPages: ExportedPagePayload[] | undefined;
          if (requestUid) {
            fallbackPages = cachedPagesRef.current.get(doc.id);
            if (!fallbackPages) {
              try {
                const loaded = await loadUserDocumentPages(requestUid, doc.id);
                if (loaded.length > 0) {
                  cachedPagesRef.current.set(doc.id, loaded);
                  fallbackPages = loaded;
                }
              } catch {
                // Fall back to server memory/vault
              }
            }
          }

          const result = await fetchDocumentInsights({
            documentId: doc.id,
            forceRegenerate,
            ...(requestUid && fallbackPages
              ? {
                  fallbackFilename: doc.filename,
                  fallbackPages: fallbackPages.map((p) => ({
                    pageNumber: p.pageNumber,
                    text: p.text,
                    detectedSections: p.detectedSections,
                    extractionMethod: p.extractionMethod,
                    ocrUsed: p.ocrUsed,
                    ocrConfidence: p.ocrConfidence,
                    lowOcrConfidence: p.lowOcrConfidence,
                    hasConflicts: p.hasConflicts,
                  })),
                }
              : { fallbackFilename: doc.filename }),
          });

          if (activeUidRef.current !== requestUid) return;
          setInsightsByDocId((prev) => ({ ...prev, [doc.id]: result }));

          // Persist insights in Firestore strictly for signed-in Google users.
          // Wait for any in-flight parent document create/replace/delete promise first
          // so Firestore Master Gate (ownsParentDocumentAfter) never races.
          if (requestUid) {
            const pendingParentSave = savingDocPromisesRef.current.get(doc.id);
            const parentReady = pendingParentSave ? await pendingParentSave : true;
            if (activeUidRef.current !== requestUid || !parentReady) return;
            try {
              await saveUserDocumentInsights(requestUid, result);
              loadedInsightsDocIdsRef.current.add(doc.id);
            } catch {
              showToast(
                'Overview generated, but could not save it to your Google account.',
                'error'
              );
            }
          }
        } catch (err) {
          if (activeUidRef.current !== requestUid) return;
          recordQuotaError(err);
          setInsightsErrorByDocId((prev) => ({
            ...prev,
            [doc.id]:
              err instanceof Error
                ? err.message
                : 'Unable to generate the document overview right now.',
          }));
        } finally {
          insightsInFlightRef.current.delete(doc.id);
          setInsightsLoadingByDocId((prev) => ({ ...prev, [doc.id]: false }));
        }
      })();
    },
    [firebaseUser, getActiveQuotaMessage, recordQuotaError, showToast]
  );

  // Hydrate already-saved Firestore insights for the active document ONLY (zero automatic Gemini calls).
  useEffect(() => {
    if (!activeDocument || !firebaseUser) return;
    if (isValidInsightsObject(insightsByDocIdRef.current[activeDocument.id], activeDocument.id)) {
      return;
    }
    if (loadedInsightsDocIdsRef.current.has(activeDocument.id)) return;
    requestDocumentInsights(activeDocument, false, { cacheOnly: true });
  }, [activeDocument, firebaseUser, requestDocumentInsights]);

  const handleDocumentUploaded = useCallback(
    (doc: DocumentRecord) => {
      setDocuments((prev) => [doc, ...prev.filter((d) => d.id !== doc.id)]);
      setActiveDocumentId(doc.id);
      attemptedInsightsRef.current.delete(doc.id);
      loadedInsightsDocIdsRef.current.add(doc.id);

      if (firebaseUser) {
        const uid = firebaseUser.uid;
        const savePromise = (async (): Promise<boolean> => {
          try {
            const exportedPages = await exportDocumentPagesForCloud(doc.id);
            cachedPagesRef.current.set(doc.id, exportedPages);
            await saveUserDocumentWithPages(uid, doc, exportedPages);
            showToast(
              `Saved "${doc.filename}" privately to your Google account.`,
              'success'
            );
            return true;
          } catch {
            showToast(
              `Indexed "${doc.filename}", but cloud save failed. Try again once connected.`,
              'error'
            );
            return false;
          } finally {
            savingDocPromisesRef.current.delete(doc.id);
          }
        })();
        savingDocPromisesRef.current.set(doc.id, savePromise);
      } else {
        showToast(
          `Indexed "${doc.filename}" temporarily for this guest session.`,
          'success'
        );
      }

      // Do not auto-call Gemini during upload; users can generate the overview on demand to save daily quota.
    },
    [firebaseUser, showToast]
  );

  const handleDocumentReplaced = useCallback(
    (doc: DocumentRecord) => {
      setDocuments((prev) => prev.map((d) => (d.id === doc.id ? doc : d)));
      setConversations((prev) => ({
        ...prev,
        [doc.id]: [],
      }));
      setHistory((prev) => prev.filter((entry) => entry.documentId !== doc.id));
      attemptedInsightsRef.current.delete(doc.id);
      loadedInsightsDocIdsRef.current.add(doc.id);
      setInsightsByDocId((prev) => {
        const copy = { ...prev };
        delete copy[doc.id];
        return copy;
      });
      setInsightsErrorByDocId((prev) => {
        const copy = { ...prev };
        delete copy[doc.id];
        return copy;
      });

      if (firebaseUser) {
        const uid = firebaseUser.uid;
        const savePromise = (async (): Promise<boolean> => {
          try {
            const exportedPages = await exportDocumentPagesForCloud(doc.id);
            cachedPagesRef.current.set(doc.id, exportedPages);
            await clearUserDocumentMessages(uid, doc.id);
            await deleteUserDocumentInsights(uid, doc.id);
            await updateUserDocumentRecord(uid, doc, exportedPages);
            return true;
          } catch {
            showToast('Replaced locally, but could not sync update to cloud.', 'error');
            return false;
          } finally {
            savingDocPromisesRef.current.delete(doc.id);
          }
        })();
        savingDocPromisesRef.current.set(doc.id, savePromise);
      }

      // Do not auto-call Gemini on document replace; stale overview was cleared above.
      showToast(`Replaced rulebook with "${doc.filename}".`, 'success');
    },
    [firebaseUser, showToast]
  );

  const handleDocumentUpdated = useCallback(
    (doc: DocumentRecord) => {
      setDocuments((prev) => prev.map((d) => (d.id === doc.id ? doc : d)));
      attemptedInsightsRef.current.delete(doc.id);
      loadedInsightsDocIdsRef.current.add(doc.id);
      setInsightsByDocId((prev) => {
        const copy = { ...prev };
        delete copy[doc.id];
        return copy;
      });
      if (firebaseUser) {
        const uid = firebaseUser.uid;
        const savePromise = (async (): Promise<boolean> => {
          try {
            const exportedPages = await exportDocumentPagesForCloud(doc.id);
            cachedPagesRef.current.set(doc.id, exportedPages);
            await deleteUserDocumentInsights(uid, doc.id);
            await updateUserDocumentRecord(uid, doc, exportedPages);
            return true;
          } catch {
            return false;
          } finally {
            savingDocPromisesRef.current.delete(doc.id);
          }
        })();
        savingDocPromisesRef.current.set(doc.id, savePromise);
      }
      // Do not auto-call Gemini on OCR retry; stale overview was cleared above.
      const remainingFailed = doc.failedPages?.length ?? 0;
      if (remainingFailed > 0) {
        showToast(
          `Retried pages on "${doc.filename}"; ${remainingFailed} page${remainingFailed === 1 ? '' : 's'} still failed.`,
          'info'
        );
      } else {
        showToast(`Updated OCR results for "${doc.filename}".`, 'success');
      }
    },
    [firebaseUser, showToast]
  );

  const handleDeleteDocument = useCallback(
    async (documentId: string) => {
      const target = documents.find((d) => d.id === documentId);
      try {
        await deleteDocument(documentId);
        if (firebaseUser) {
          await deleteUserDocumentCascade(firebaseUser.uid, documentId);
        }
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : 'Could not remove document.',
          'error'
        );
        return;
      }

      cachedPagesRef.current.delete(documentId);
      loadedMsgDocIdsRef.current.delete(documentId);
      loadedInsightsDocIdsRef.current.delete(documentId);
      insightsInFlightRef.current.delete(documentId);
      attemptedInsightsRef.current.delete(documentId);
      savingDocPromisesRef.current.delete(documentId);

      setInsightsByDocId((prev) => {
        const copy = { ...prev };
        delete copy[documentId];
        return copy;
      });
      setInsightsErrorByDocId((prev) => {
        const copy = { ...prev };
        delete copy[documentId];
        return copy;
      });

      setDocuments((prev) => {
        const next = prev.filter((d) => d.id !== documentId);
        setActiveDocumentId((currId) =>
          currId === documentId ? next[0]?.id ?? null : currId
        );
        return next;
      });
      setConversations((prev) => {
        const copy = { ...prev };
        delete copy[documentId];
        return copy;
      });
      setHistory((prev) => prev.filter((h) => h.documentId !== documentId));
      if (target) {
        showToast(
          firebaseUser
            ? `Permanently deleted "${target.filename}".`
            : `Removed "${target.filename}" from guest session.`,
          'info'
        );
      }
    },
    [documents, firebaseUser, showToast]
  );

  const handleSendQuestion = useCallback(
    async (question: string, overrideDocId?: string) => {
      const doc = overrideDocId
        ? documents.find((d) => d.id === overrideDocId)
        : activeDocument;
      if (!doc || isAskingRef.current || isAsking) return;

      const userMsg: ChatMessage = {
        id: makeId(),
        role: 'user',
        content: question,
        timestamp: new Date().toISOString(),
        documentId: doc.id,
        documentFilename: doc.filename,
      };

      const priorMessages = conversationsRef.current[doc.id] ?? [];

      // Client-side per-document cache reuse for repeated self-contained questions (0 Gemini calls).
      const normalizedQuestion = normalizeQuestionKey(question);
      const canReuseSavedAnswer =
        normalizedQuestion.length >= 6 && !isFollowUpQuestion(question, priorMessages.length);
      if (canReuseSavedAnswer) {
        for (let i = priorMessages.length - 2; i >= 0; i--) {
          const prevUser = priorMessages[i];
          const prevReply = priorMessages[i + 1];
          if (
            prevUser.role === 'user' &&
            prevUser.documentId === doc.id &&
            normalizeQuestionKey(prevUser.content) === normalizedQuestion &&
            prevReply.role === 'assistant' &&
            !prevReply.error &&
            prevReply.assistantData &&
            prevReply.assistantData.verification?.documentId === doc.id
          ) {
            const reusedMsg: ChatMessage = {
              id: makeId(),
              role: 'assistant',
              content: prevReply.content,
              timestamp: new Date().toISOString(),
              documentId: doc.id,
              documentFilename: doc.filename,
              assistantData: { ...prevReply.assistantData, cached: true },
            };
            setConversations((prev) => ({
              ...prev,
              [doc.id]: [...(prev[doc.id] ?? []), userMsg, reusedMsg],
            }));
            showToast('Reused saved answer for this document (no new AI request used).', 'info');
            return;
          }
        }
      }

      // If rate-limit or daily quota cooldown is active, show the friendly message without retrying Gemini.
      const activeQuotaMsg = getActiveQuotaMessage();
      if (activeQuotaMsg) {
        const quotaMsg: ChatMessage = {
          id: makeId(),
          role: 'assistant',
          content: '',
          error: activeQuotaMsg,
          timestamp: new Date().toISOString(),
          documentId: doc.id,
          documentFilename: doc.filename,
        };
        setConversations((prev) => ({
          ...prev,
          [doc.id]: [...(prev[doc.id] ?? []), userMsg, quotaMsg],
        }));
        return;
      }

      const historyForApi = priorMessages
        .filter((m) => !m.error)
        .slice(-6)
        .map((m) => ({
          role: m.role,
          content: m.content,
        }));

      isAskingRef.current = true;
      setConversations((prev) => ({
        ...prev,
        [doc.id]: [...(prev[doc.id] ?? []), userMsg],
      }));
      setIsAsking(true);

      if (firebaseUser) {
        void saveUserChatMessage(firebaseUser.uid, userMsg).catch(() => {});
      }

      try {
        // For authenticated Google users, load saved Firestore pages if not cached locally
        // so Q&A continues working seamlessly across re-logins and server restarts
        let fallbackPages: ExportedPagePayload[] | undefined;
        if (firebaseUser) {
          fallbackPages = cachedPagesRef.current.get(doc.id);
          if (!fallbackPages) {
            try {
              const loaded = await loadUserDocumentPages(firebaseUser.uid, doc.id);
              if (loaded.length > 0) {
                cachedPagesRef.current.set(doc.id, loaded);
                fallbackPages = loaded;
              }
            } catch {
              // Fall back to server memory if available
            }
          }
        }

        const response = await askAssistant({
          documentId: doc.id,
          question,
          history: historyForApi,
          ...(firebaseUser && fallbackPages
            ? {
                fallbackFilename: doc.filename,
                fallbackPages: fallbackPages.map((p) => ({
                  pageNumber: p.pageNumber,
                  text: p.text,
                  detectedSections: p.detectedSections,
                  extractionMethod: p.extractionMethod,
                  ocrUsed: p.ocrUsed,
                  ocrConfidence: p.ocrConfidence,
                  lowOcrConfidence: p.lowOcrConfidence,
                  hasConflicts: p.hasConflicts,
                })),
              }
            : {}),
        });

        const assistantMsg: ChatMessage = {
          id: makeId(),
          role: 'assistant',
          content: response.answer,
          timestamp: new Date().toISOString(),
          documentId: doc.id,
          documentFilename: doc.filename,
          assistantData: response,
        };

        setConversations((prev) => ({
          ...prev,
          [doc.id]: [...(prev[doc.id] ?? []), assistantMsg],
        }));

        const historyEntry: HistoryEntry = {
          id: assistantMsg.id,
          documentId: doc.id,
          documentFilename: doc.filename,
          question,
          answer: response.answer,
          verificationStatus: response.verification.status,
          matchedPages: response.verification.matchedPages,
          timestamp: assistantMsg.timestamp,
          foundInDocument: response.foundInDocument,
        };

        setHistory((prev) => [historyEntry, ...prev]);

        if (firebaseUser) {
          void Promise.all([
            saveUserChatMessage(firebaseUser.uid, assistantMsg),
            saveUserHistoryEntry(firebaseUser.uid, historyEntry),
          ]).catch(() => {});
        }
      } catch (err) {
        recordQuotaError(err);
        const errMessage =
          err instanceof Error
            ? err.message
            : 'Unable to answer this question right now.';
        const errorMsg: ChatMessage = {
          id: makeId(),
          role: 'assistant',
          content: '',
          error: errMessage,
          timestamp: new Date().toISOString(),
          documentId: doc.id,
          documentFilename: doc.filename,
        };
        setConversations((prev) => ({
          ...prev,
          [doc.id]: [...(prev[doc.id] ?? []), errorMsg],
        }));
      } finally {
        isAskingRef.current = false;
        setIsAsking(false);
      }
    },
    [documents, activeDocument, isAsking, firebaseUser, getActiveQuotaMessage, recordQuotaError, showToast]
  );

  const handleResetActiveChat = useCallback(() => {
    if (!activeDocument) return;
    const docId = activeDocument.id;
    setConversations((prev) => ({
      ...prev,
      [docId]: [],
    }));
    if (firebaseUser) {
      void clearUserDocumentMessages(firebaseUser.uid, docId).catch(() => {});
    }
    showToast(`Cleared chat for "${activeDocument.filename}".`, 'info');
  }, [activeDocument, firebaseUser, showToast]);

  const handleDeleteHistoryEntry = useCallback(
    (entryId: string) => {
      setHistory((prev) => prev.filter((e) => e.id !== entryId));
      if (firebaseUser) {
        void deleteUserHistoryEntry(firebaseUser.uid, entryId).catch(() => {
          showToast('Could not delete saved history entry.', 'error');
        });
      }
    },
    [firebaseUser, showToast]
  );

  const handleClearAllHistory = useCallback(() => {
    setHistory([]);
    if (firebaseUser) {
      void clearAllUserHistory(firebaseUser.uid).catch(() => {
        showToast('Could not clear saved cloud history.', 'error');
      });
    }
    showToast(
      firebaseUser ? 'Saved chat history deleted.' : 'Guest chat history cleared.',
      'info'
    );
  }, [firebaseUser, showToast]);

  const handleSelectDocumentForChat = useCallback((docId: string) => {
    setActiveDocumentId(docId);
    setActiveSection('assistant');
  }, []);

  const handleAskQuickQuestionFromDashboard = useCallback(
    (question: string) => {
      if (!activeDocument) {
        setActiveSection('assistant');
        showToast('Upload a PDF rulebook first to ask this question.', 'info');
        return;
      }
      setActiveSection('assistant');
      void handleSendQuestion(question, activeDocument.id);
    },
    [activeDocument, handleSendQuestion, showToast]
  );

  const loadCloudPagesForInspector = useCallback(
    async (docId: string): Promise<ExportedPagePayload[]> => {
      if (!firebaseUser) return [];
      const cached = cachedPagesRef.current.get(docId);
      if (cached && cached.length > 0) return cached;
      const loaded = await loadUserDocumentPages(firebaseUser.uid, docId);
      if (loaded.length > 0) {
        cachedPagesRef.current.set(docId, loaded);
      }
      return loaded;
    },
    [firebaseUser]
  );

  const handleOpenInspector = useCallback(
    (
      doc: DocumentRecord,
      pageNumber = 1,
      highlightQuote?: string,
      fallbackExcerpt?: string
    ) => {
      setInspector({
        open: true,
        documentId: doc.id,
        filename: doc.filename,
        pageNumber,
        totalPages: doc.totalPages,
        highlightQuote,
        fallbackExcerpt,
      });
    },
    []
  );

  if (!authReady) {
    return (
      <div className="flex min-h-screen w-full items-center justify-center bg-[#070B1A] text-[#F8FAFC]">
        <div className="flex items-center gap-3 text-sm text-[#94A3B8]">
          <Loader2 className="h-5 w-5 animate-spin text-[#38BDF8]" />
          <span>Checking your Festora AI session…</span>
        </div>
      </div>
    );
  }

  if (showWelcome) {
    return (
      <WelcomeScreen
        onContinueGuest={handleContinueGuest}
        onSignInGoogle={handleSignInGoogle}
        signingIn={signingIn}
        errorMessage={authError}
      />
    );
  }

  return (
    <div className="relative min-h-screen w-full overflow-x-clip bg-[#070B1A] text-[#F8FAFC]">
      {/* Refined atmospheric aurora backdrop + subtle architectural grid */}
      <div
        className="pointer-events-none fixed inset-0 overflow-hidden"
        aria-hidden="true"
      >
        <div className="bg-mesh-grid absolute inset-0 opacity-75" />
        <div className="animate-aurora-a absolute -top-48 left-1/4 h-[520px] w-[520px] rounded-full bg-[#8B5CF6]/13 blur-[140px]" />
        <div className="animate-aurora-b absolute top-12 -right-32 h-[480px] w-[480px] rounded-full bg-[#3B82F6]/12 blur-[140px]" />
        <div className="animate-aurora-c absolute -bottom-32 left-1/3 h-[420px] w-[420px] rounded-full bg-[#22D3EE]/10 blur-[140px]" />
      </div>

      <div className="relative z-10 flex min-h-screen w-full flex-col md:flex-row">
        {/* Mobile header */}
        <MobileTopBar
          activeSection={activeSection}
          onOpenMobile={() => setMobileMenuOpen(true)}
        />

        {/* Responsive sidebar */}
        <Sidebar
          activeSection={activeSection}
          onNavigate={setActiveSection}
          collapsed={sidebarCollapsed}
          onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
          mobileOpen={mobileMenuOpen}
          onOpenMobile={() => setMobileMenuOpen(true)}
          onCloseMobile={() => setMobileMenuOpen(false)}
          documentCount={documents.length}
          historyCount={history.length}
          authMode={authMode}
          userDisplayName={firebaseUser?.displayName}
          userEmail={firebaseUser?.email}
          userPhotoURL={firebaseUser?.photoURL}
          onSignInGoogle={() => void handleSignInGoogle()}
          onSignOut={() => void handleSignOut()}
        />

        {/* Right workspace column */}
        <div className="flex min-w-0 flex-1 flex-col">
          <TopWorkspaceBar
            activeSection={activeSection}
            activeDocumentName={activeDocument?.filename ?? null}
            onNavigate={setActiveSection}
          />

          {/* Main workspace viewport with smooth keyed page transitions */}
          <main className="min-w-0 flex-1 px-4 py-5 sm:px-6 md:py-6 lg:px-8">
            <div key={activeSection} className="animate-page-enter">
              {activeSection === 'dashboard' && (
                <DashboardView
                  documents={documents}
                  activeDocumentId={activeDocument?.id ?? null}
                  activeInsights={activeDocument ? insightsByDocId[activeDocument.id] ?? null : null}
                  totalQuestions={history.length}
                  verifiedAnswers={verifiedAnswersCount}
                  onNavigate={setActiveSection}
                  onDocumentUploaded={handleDocumentUploaded}
                  onSelectDocumentForChat={handleSelectDocumentForChat}
                  onAskQuickQuestion={handleAskQuickQuestionFromDashboard}
                  onInspectDocument={(doc) => handleOpenInspector(doc, 1)}
                />
              )}

              {activeSection === 'assistant' && (
                <AssistantView
                  documents={documents}
                  activeDocumentId={activeDocument?.id ?? null}
                  messages={activeMessages}
                  isAsking={isAsking}
                  insights={activeDocument ? insightsByDocId[activeDocument.id] ?? null : null}
                  insightsLoading={
                    activeDocument ? Boolean(insightsLoadingByDocId[activeDocument.id]) : false
                  }
                  insightsError={
                    activeDocument ? insightsErrorByDocId[activeDocument.id] ?? null : null
                  }
                  onRequestInsights={requestDocumentInsights}
                  onSelectDocument={setActiveDocumentId}
                  onSendQuestion={(q) => handleSendQuestion(q)}
                  onResetChat={handleResetActiveChat}
                  onDocumentUploaded={handleDocumentUploaded}
                  onInspectPage={handleOpenInspector}
                />
              )}

              {activeSection === 'documents' && (
                <DocumentsView
                  documents={documents}
                  activeDocumentId={activeDocument?.id ?? null}
                  authMode={authMode}
                  insightsByDocId={insightsByDocId}
                  insightsLoadingByDocId={insightsLoadingByDocId}
                  insightsErrorByDocId={insightsErrorByDocId}
                  onRequestInsights={requestDocumentInsights}
                  onUploaded={handleDocumentUploaded}
                  onReplaced={handleDocumentReplaced}
                  onUpdated={handleDocumentUpdated}
                  onDelete={handleDeleteDocument}
                  onSelectForChat={handleSelectDocumentForChat}
                  onInspectDocument={(doc, pageNum = 1, quote) =>
                    handleOpenInspector(doc, pageNum, quote)
                  }
                />
              )}

              {activeSection === 'history' && (
                <HistoryView
                  entries={history}
                  authMode={authMode}
                  onOpenConversation={(docId) => {
                    setActiveDocumentId(docId);
                    setActiveSection('assistant');
                  }}
                  onDeleteEntry={handleDeleteHistoryEntry}
                  onClearHistory={handleClearAllHistory}
                />
              )}

              {activeSection === 'about' && <AboutView />}
            </div>
          </main>
        </div>
      </div>

      {/* Global PDF page inspector modal */}
      <PageInspectorModal
        open={inspector.open}
        documentId={inspector.documentId}
        filename={inspector.filename}
        initialPage={inspector.pageNumber}
        totalPages={inspector.totalPages}
        highlightQuote={inspector.highlightQuote}
        fallbackExcerpt={inspector.fallbackExcerpt}
        onLoadCloudPages={firebaseUser ? loadCloudPagesForInspector : undefined}
        onClose={() => setInspector((prev) => ({ ...prev, open: false }))}
      />

      {/* Non-blocking glass status toast */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`animate-toast-in fixed bottom-4 right-4 z-50 flex max-w-sm items-center gap-3 rounded-2xl border px-4 py-3 text-sm text-[#F8FAFC] shadow-2xl backdrop-blur-xl ${
            toast.tone === 'success'
              ? 'border-[#34D399]/35 bg-[#0D1A2B]/92'
              : toast.tone === 'error'
                ? 'border-rose-400/35 bg-[#1C1022]/92'
                : 'border-[#38BDF8]/30 bg-[#0F1730]/92'
          }`}
        >
          {toast.tone === 'success' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-[#34D399]" />
          ) : (
            <Info
              className={`h-4 w-4 shrink-0 ${
                toast.tone === 'error' ? 'text-rose-400' : 'text-[#38BDF8]'
              }`}
            />
          )}
          <span className="flex-1 text-xs leading-snug sm:text-sm">
            {toast.message}
          </span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss notification"
            className="rounded-lg p-1 text-[#94A3B8] transition-colors hover:bg-white/[0.08] hover:text-[#F8FAFC]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
