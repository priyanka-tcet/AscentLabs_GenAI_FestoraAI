export type NavSection =
  | 'dashboard'
  | 'assistant'
  | 'documents'
  | 'history'
  | 'about';

export type AuthMode = 'guest' | 'user';

export type VerificationStatus =
  | 'Verified'
  | 'Partially Verified'
  | 'Not Verified';

export type MatchType = 'exact' | 'normalized' | 'partial' | 'unmatched';

export type ExtractionMethod = 'text' | 'ocr' | 'mixed' | 'empty';

export interface ExtractedTable {
  headers: string[];
  rows: string[][];
  source: 'text' | 'ocr';
  hasHeaderRow: boolean;
}

export interface ExtractionConflict {
  type: 'time' | 'date' | 'amount';
  subject: string;
  nativeValue: string;
  ocrValue: string;
  nativeSnippet: string;
  ocrSnippet: string;
  severity: 'high' | 'medium';
}

export interface DocumentPageSummary {
  pageNumber: number;
  charCount: number;
  wordCount: number;
  detectedSections: string[];
  preview: string;
  hasImages?: boolean;
  needsOcr?: boolean;
  extractionMethod?: ExtractionMethod;
  ocrUsed?: boolean;
  ocrConfidence?: number;
  lowOcrConfidence?: boolean;
  tableCount?: number;
  hasConflicts?: boolean;
}

export type ProcessingStage =
  | 'uploading'
  | 'reading'
  | 'extracting'
  | 'ocr'
  | 'indexing'
  | 'ready'
  | 'error';

export interface UploadJobStatus {
  jobId: string;
  documentId?: string;
  filename: string;
  sizeBytes: number;
  stage: ProcessingStage;
  totalPages: number;
  completedPages: number;
  remainingPages: number;
  ocrTotalPages: number;
  ocrCompletedPages: number;
  cachedOcrPages: number;
  skippedOcrPages: number;
  failedPages: number[];
  elapsedMs: number;
  error?: string;
  document?: DocumentRecord;
}

export interface DocumentRecord {
  id: string;
  filename: string;
  sizeBytes: number;
  uploadedAt: string;
  totalPages: number;
  totalWords: number;
  totalChars: number;
  processingStatus: 'ready';
  pages: DocumentPageSummary[];
  imageOnlyPages?: number[];
  mixedContentPages?: number[];
  ocrPages?: number[];
  mixedOcrPages?: number[];
  lowConfidencePages?: number[];
  ocrSkippedPages?: number[];
  skippedDecorativePages?: number[];
  cachedOcrPages?: number[];
  failedPages?: number[];
  conflictPages?: number[];
  ocrAverageConfidence?: number;
  ocrNotice?: string;
  extractionWarnings?: string[];
  processingTimeMs?: number;
  hasPrivatePdf?: boolean;
}

export interface DocumentPageContent {
  documentId: string;
  filename: string;
  totalPages: number;
  pageNumber: number;
  text: string;
  detectedSections: string[];
  hasImages?: boolean;
  needsOcr?: boolean;
  extractionMethod?: ExtractionMethod;
  ocrUsed?: boolean;
  ocrConfidence?: number;
  lowOcrConfidence?: boolean;
  nativeText?: string;
  ocrText?: string;
  ocrPreprocessing?: string[];
  detectedRotation?: number;
  deskewAngle?: number;
  tables?: ExtractedTable[];
  conflicts?: ExtractionConflict[];
  hasConflicts?: boolean;
  hasPreviewImage?: boolean;
  lowConfidenceWordCount?: number;
  totalOcrWordCount?: number;
}

export interface VerifiedCitation {
  pageNumber: number;
  claimedPageNumber: number;
  pageCorrected: boolean;
  section: string;
  quote: string;
  sourceExcerpt: string;
  matchType: MatchType;
  matchScore: number;
  extractionMethod?: ExtractionMethod;
  ocrUsed?: boolean;
  ocrConfidence?: number;
  lowOcrConfidence?: boolean;
  hasConflicts?: boolean;
}

export interface VerificationReport {
  status: VerificationStatus;
  reason: string;
  documentId: string;
  documentFilename: string;
  matchedCitationsCount: number;
  totalCitationsCount: number;
  matchedPages: number[];
  citations: VerifiedCitation[];
  validatedAt: string;
  hasConflicts?: boolean;
}

export interface AssistantStructuredPayload {
  answer: string;
  directFacts: string[];
  interpretation: string;
  foundInDocument: boolean;
  ambiguityNote: string;
  verification: VerificationReport;
  cached?: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  documentId: string;
  documentFilename: string;
  assistantData?: AssistantStructuredPayload;
  error?: string;
}

export interface SessionConversation {
  documentId: string;
  documentFilename: string;
  messages: ChatMessage[];
  updatedAt: string;
}

export interface HistoryEntry {
  id: string;
  documentId: string;
  documentFilename: string;
  question: string;
  answer: string;
  verificationStatus: VerificationStatus;
  matchedPages: number[];
  timestamp: string;
  foundInDocument: boolean;
}

export type InsightCaution = 'low_ocr' | 'conflict';

export interface InsightCitationItem {
  text: string;
  pageNumber: number;
  supportingQuote?: string;
  caution?: InsightCaution;
}

export interface EventInfoItem {
  label: string;
  value: string;
  pageNumber: number;
  supportingQuote?: string;
  caution?: InsightCaution;
}

export interface EventInfoGroups {
  dates: EventInfoItem[];
  deadlines: EventInfoItem[];
  venue: EventInfoItem[];
  timings: EventInfoItem[];
  dressCode: EventInfoItem[];
  eligibilityOrFees: EventInfoItem[];
  importantInstructions: EventInfoItem[];
}

export type SuggestedQuestionCategory =
  | 'Schedule'
  | 'Rules'
  | 'Deadlines'
  | 'Registration'
  | 'Eligibility'
  | 'Venue'
  | 'General';

export interface SuggestedQuestion {
  question: string;
  category: SuggestedQuestionCategory;
  pageNumber?: number;
}

export interface DocumentInsights {
  documentId: string;
  filename: string;
  summary: {
    title: string;
    purpose: string;
    overview: string;
    keyPoints: InsightCitationItem[];
  };
  eventInfo: EventInfoGroups;
  suggestedQuestions: SuggestedQuestion[];
  meta: {
    generatedAt: string;
    sourcePageCount: number;
    truncated: boolean;
    hasLowOcrCaution: boolean;
    hasConflictCaution: boolean;
    model: string;
  };
}

