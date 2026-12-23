import { useEffect, useState } from 'react';
import {
  Cloud,
  FileText,
  History,
  Info,
  LayoutDashboard,
  LogIn,
  LogOut,
  Menu,
  MessageSquareText,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  ShieldCheck,
  User,
  X,
} from 'lucide-react';
import type { AuthMode, NavSection } from '../types/festora';
import { FestoraIcon, FestoraWordmark } from './FestoraLogo';
import { Button } from './ui';

interface SidebarProps {
  activeSection: NavSection;
  onNavigate: (section: NavSection) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onOpenMobile: () => void;
  onCloseMobile: () => void;
  documentCount: number;
  historyCount: number;
  authMode: AuthMode;
  userDisplayName?: string | null;
  userEmail?: string | null;
  userPhotoURL?: string | null;
  onSignInGoogle: () => void;
  onSignOut: () => void;
}

const NAV_ITEMS: Array<{
  id: NavSection;
  label: string;
  icon: typeof LayoutDashboard;
}> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'assistant', label: 'Rulebook Assistant', icon: MessageSquareText },
  { id: 'documents', label: 'My Documents', icon: FileText },
  { id: 'history', label: 'Chat History', icon: History },
  { id: 'about', label: 'About Festora', icon: Info },
];

export function getNavLabel(section: NavSection): string {
  return NAV_ITEMS.find((n) => n.id === section)?.label ?? 'Festora AI';
}

export function MobileTopBar({
  activeSection,
  onOpenMobile,
}: {
  activeSection: NavSection;
  onOpenMobile: () => void;
}) {
  const currentLabel = getNavLabel(activeSection);

  return (
    <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-4 border-b border-white/[0.08] bg-[#070B1A]/88 px-4 backdrop-blur-xl md:hidden">
      <div className="flex min-w-0 items-center gap-2.5">
        <FestoraWordmark compact />
        <span className="hidden text-xs text-[#64748B] sm:inline" aria-hidden="true">
          /
        </span>
        <span
          key={activeSection}
          className="animate-fade-up hidden truncate text-xs font-medium text-[#94A3B8] sm:inline"
        >
          {currentLabel}
        </span>
      </div>
      <button
        type="button"
        onClick={onOpenMobile}
        aria-label="Open navigation menu"
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/12 bg-[#0F1730]/90 text-[#F8FAFC] transition-all duration-200 hover:border-[#8B5CF6]/45 hover:bg-[#152042] active:scale-95"
      >
        <Menu className="h-5 w-5" />
      </button>
    </header>
  );
}

interface TopWorkspaceBarProps {
  activeSection: NavSection;
  activeDocumentName: string | null;
  onNavigate: (section: NavSection) => void;
}

export function TopWorkspaceBar({
  activeSection,
  activeDocumentName,
  onNavigate,
}: TopWorkspaceBarProps) {
  const currentLabel = getNavLabel(activeSection);

  return (
    <header className="sticky top-0 z-20 hidden h-16 items-center justify-between gap-6 border-b border-white/[0.07] bg-[#070B1A]/75 px-6 backdrop-blur-xl md:flex lg:px-8">
      {/* Contextual breadcrumb */}
      <div className="flex min-w-0 items-center gap-2.5 text-sm">
        <span className="whitespace-nowrap text-[#64748B]">Festora AI</span>
        <span className="text-[#475569]" aria-hidden="true">
          /
        </span>
        <span
          key={activeSection}
          className="animate-fade-up whitespace-nowrap font-medium text-[#F8FAFC]"
        >
          {currentLabel}
        </span>
        {activeDocumentName && (
          <>
            <span className="hidden text-[#475569] lg:inline" aria-hidden="true">
              /
            </span>
            <span className="hidden max-w-[260px] truncate text-xs text-[#94A3B8] lg:inline">
              {activeDocumentName}
            </span>
          </>
        )}
      </div>

      {/* Contextual actions */}
      <div className="flex shrink-0 items-center gap-2.5">
        {activeSection !== 'documents' && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onNavigate('documents')}
          >
            <Plus className="h-3.5 w-3.5 text-[#38BDF8]" aria-hidden="true" />
            <span>Upload PDF</span>
          </Button>
        )}
        {activeSection !== 'assistant' && (
          <Button
            variant="primary"
            size="sm"
            onClick={() => onNavigate('assistant')}
          >
            <MessageSquareText className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Open Assistant</span>
          </Button>
        )}
      </div>
    </header>
  );
}

export function Sidebar({
  activeSection,
  onNavigate,
  collapsed,
  onToggleCollapse,
  mobileOpen,
  onCloseMobile,
  documentCount,
  historyCount,
  authMode,
  userDisplayName,
  userEmail,
  userPhotoURL,
  onSignInGoogle,
  onSignOut,
}: SidebarProps) {
  // Keep drawer mounted briefly during exit animation so closing slides smoothly
  const [drawerMounted, setDrawerMounted] = useState(mobileOpen);
  const [drawerClosing, setDrawerClosing] = useState(false);

  useEffect(() => {
    if (mobileOpen) {
      setDrawerMounted(true);
      setDrawerClosing(false);
    } else if (drawerMounted) {
      setDrawerClosing(true);
      const timer = window.setTimeout(() => {
        setDrawerMounted(false);
        setDrawerClosing(false);
      }, 220);
      return () => window.clearTimeout(timer);
    }
  }, [mobileOpen, drawerMounted]);

  // Close drawer on Escape key
  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseMobile();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileOpen, onCloseMobile]);

  const handleSelect = (section: NavSection) => {
    onNavigate(section);
    onCloseMobile();
  };

  const renderNavContent = (isCompact: boolean, showMobileClose: boolean) => (
    <div className="flex h-full flex-col justify-between border-r border-white/[0.08] bg-gradient-to-b from-[#0A1024] via-[#090E20] to-[#070B1A]">
      <div>
        <div
          className={`flex h-16 items-center border-b border-white/[0.07] ${
            isCompact ? 'justify-center px-2' : 'justify-between px-5'
          }`}
        >
          {isCompact ? (
            <button
              type="button"
              onClick={() => handleSelect('dashboard')}
              title="Festora AI"
              aria-label="Festora AI Dashboard"
              className="flex h-10 w-10 items-center justify-center rounded-xl transition-transform duration-200 hover:scale-105 active:scale-95"
            >
              <FestoraIcon size={32} />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => handleSelect('dashboard')}
              className="text-left transition-opacity duration-150 hover:opacity-90 focus-visible:rounded-lg"
            >
              <FestoraWordmark />
            </button>
          )}

          {showMobileClose && (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close navigation menu"
              className="flex h-10 w-10 items-center justify-center rounded-xl text-[#94A3B8] transition-all duration-150 hover:bg-white/[0.07] hover:text-[#F8FAFC] active:scale-95"
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </div>

        {/* Navigation links */}
        <nav
          className={`mt-5 space-y-1.5 ${isCompact ? 'px-2.5' : 'px-3.5'}`}
          aria-label="Primary"
        >
          {!isCompact && (
            <p className="mb-2 px-3 text-[11px] font-medium tracking-wide text-[#64748B]">
              Workspace
            </p>
          )}
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.id;
            const count =
              item.id === 'documents'
                ? documentCount
                : item.id === 'history'
                  ? historyCount
                  : undefined;

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelect(item.id)}
                title={isCompact ? item.label : undefined}
                aria-current={active ? 'page' : undefined}
                className={`group relative flex w-full items-center overflow-hidden rounded-xl transition-[background-color,border-color,color,box-shadow,transform] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] active:scale-[0.985] ${
                  isCompact
                    ? 'h-11 justify-center px-0'
                    : 'min-h-[42px] justify-between gap-3 px-3.5 py-2'
                } ${
                  active
                    ? 'border border-[#8B5CF6]/35 bg-gradient-to-r from-[#8B5CF6]/22 via-[#3B82F6]/14 to-[#22D3EE]/10 text-[#F8FAFC] shadow-[0_6px_22px_-12px_rgba(139,92,246,0.72)]'
                    : 'border border-transparent text-[#94A3B8] hover:translate-x-[2px] hover:bg-white/[0.045] hover:text-[#F8FAFC]'
                }`}
              >
                {/* Animated active hairline indicator */}
                {active && !isCompact && (
                  <span
                    className="animate-nav-indicator absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full bg-gradient-to-b from-[#A78BFA] via-[#60A5FA] to-[#22D3EE]"
                    aria-hidden="true"
                  />
                )}

                <span className="flex min-w-0 items-center gap-3">
                  <Icon
                    className={`h-[18px] w-[18px] shrink-0 transition-all duration-200 ${
                      active
                        ? 'scale-105 text-[#38BDF8]'
                        : 'text-[#64748B] group-hover:scale-105 group-hover:text-[#C4B5FD]'
                    }`}
                    aria-hidden="true"
                  />
                  {!isCompact && (
                    <span className="truncate whitespace-nowrap text-[13.5px] font-medium">
                      {item.label}
                    </span>
                  )}
                </span>

                {!isCompact && typeof count === 'number' && count > 0 && (
                  <span
                    className={`min-w-[20px] text-right text-xs font-medium tabular-nums transition-colors duration-200 ${
                      active ? 'text-[#DDD6FE]' : 'text-[#64748B] group-hover:text-[#94A3B8]'
                    }`}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {!isCompact && (
          <div className="mx-3.5 mt-6 rounded-2xl border border-white/[0.07] bg-gradient-to-br from-[#131C3A]/70 to-[#0C1226]/70 p-3.5 transition-colors duration-200 hover:border-white/[0.12]">
            <div className="flex items-center gap-2 text-xs font-medium text-[#C4B5FD]">
              {authMode === 'user' ? (
                <>
                  <Cloud className="h-3.5 w-3.5 shrink-0 text-[#34D399]" aria-hidden="true" />
                  <span className="text-[#6EE7B7]">Private Account</span>
                </>
              ) : (
                <>
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[#38BDF8]" aria-hidden="true" />
                  <span>Temporary Guest</span>
                </>
              )}
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-[#94A3B8]">
              {authMode === 'user'
                ? 'Your PDFs and chats are saved privately to your Google account with no public links.'
                : 'Guest PDFs and chats stay in temporary session memory and expire automatically.'}
            </p>
          </div>
        )}
      </div>

      {/* Bottom section */}
      <div className="space-y-2 border-t border-white/[0.07] p-3">
        {!showMobileClose && (
          <button
            type="button"
            onClick={onToggleCollapse}
            aria-label={isCompact ? 'Expand sidebar' : 'Collapse sidebar'}
            title={isCompact ? 'Expand sidebar' : 'Collapse sidebar'}
            className={`hidden w-full items-center rounded-xl text-[#94A3B8] transition-all duration-150 hover:bg-white/[0.05] hover:text-[#F8FAFC] active:scale-[0.985] md:flex ${
              isCompact ? 'h-10 justify-center' : 'h-10 gap-3 px-3'
            }`}
          >
            {isCompact ? (
              <PanelLeftOpen className="h-4 w-4" />
            ) : (
              <>
                <PanelLeftClose className="h-4 w-4 shrink-0" />
                <span className="whitespace-nowrap text-xs font-medium">
                  Collapse Sidebar
                </span>
              </>
            )}
          </button>
        )}

        <div
          className={`flex flex-col gap-2 rounded-xl border border-white/[0.08] bg-[#0F1730]/75 transition-colors duration-200 hover:border-white/[0.14] ${
            isCompact ? 'items-center p-2' : 'p-2.5'
          }`}
          title={
            isCompact
              ? authMode === 'user'
                ? userDisplayName || userEmail || 'Google Account'
                : 'Guest Mode (temporary)'
              : undefined
          }
        >
          <div className={`flex items-center ${isCompact ? 'justify-center' : 'gap-2.5'}`}>
            {authMode === 'user' && userPhotoURL ? (
              <img
                src={userPhotoURL}
                alt={userDisplayName || 'Account avatar'}
                referrerPolicy="no-referrer"
                className="h-9 w-9 shrink-0 rounded-lg border border-[#8B5CF6]/35 object-cover"
              />
            ) : (
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#8B5CF6]/30 bg-gradient-to-br from-[#8B5CF6]/25 via-[#3B82F6]/18 to-[#22D3EE]/18 text-[#DDD6FE]">
                <User className="h-4 w-4" aria-hidden="true" />
              </div>
            )}
            {!isCompact && (
              <div className="min-w-0 flex-1 leading-tight">
                <p className="truncate text-[13px] font-medium text-[#F8FAFC]">
                  {authMode === 'user'
                    ? userDisplayName || 'Google User'
                    : 'Guest Student'}
                </p>
                <p className="truncate text-[11px] text-[#64748B]">
                  {authMode === 'user'
                    ? userEmail || 'Signed in'
                    : 'Temporary session'}
                </p>
              </div>
            )}
          </div>

          {!isCompact &&
            (authMode === 'user' ? (
              <button
                type="button"
                onClick={onSignOut}
                className="flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] text-xs font-medium text-[#CBD5E1] transition-colors hover:border-rose-400/35 hover:bg-rose-500/10 hover:text-rose-200"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Sign out</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={onSignInGoogle}
                className="flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-[#8B5CF6]/35 bg-[#8B5CF6]/15 text-xs font-medium text-[#DDD6FE] transition-colors hover:border-[#A78BFA]/55 hover:bg-[#8B5CF6]/25 hover:text-white"
              >
                <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Sign in to save</span>
              </button>
            ))}
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop / Tablet persistent sidebar */}
      <aside
        className={`hidden shrink-0 transition-[width] duration-250 ease-[cubic-bezier(0.16,1,0.3,1)] md:sticky md:top-0 md:block md:h-screen ${
          collapsed ? 'w-[76px]' : 'w-[260px]'
        }`}
      >
        {renderNavContent(collapsed, false)}
      </aside>

      {/* Mobile slide-over drawer with smooth enter & exit */}
      {drawerMounted && (
        <div
          className="fixed inset-0 z-50 flex md:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
        >
          <div
            className={`fixed inset-0 bg-[#030510]/80 backdrop-blur-sm ${
              drawerClosing ? 'animate-backdrop-out' : 'animate-backdrop-in'
            }`}
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside
            className={`relative z-10 h-full w-72 max-w-[85vw] shadow-2xl ${
              drawerClosing ? 'animate-drawer-out' : 'animate-drawer-in'
            }`}
          >
            {renderNavContent(false, true)}
          </aside>
        </div>
      )}
    </>
  );
}
