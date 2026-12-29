/**
 * AboutDialog — what this app is based on, who wrote it, its license and where
 * its source is. Opened from the editor's Help menu and from the page header's
 * menu. Looks and behaves like MessageDialogHost, whose message is plain text
 * and cannot hold the link.
 */

import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { SOURCE_URL } from '../../lib/sourceUrl';
import { BrandTile } from './BrandMark';

export const AboutDialog = ({ onClose }: { onClose: () => void }) => {
  const { t } = useTranslation();
  const titleId = useId();
  const okRef = useRef<HTMLButtonElement | null>(null);
  const closeRef = useRef(onClose);

  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    okRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'var(--color-bg-overlay)',
        backdropFilter: 'blur(4px)',
        zIndex: 9700,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          boxSizing: 'border-box',
          width: 440,
          maxWidth: 'calc(100vw - 32px)',
          maxHeight: 'calc(100vh - 64px)',
          overflowY: 'auto',
          background: 'var(--wb-5)',
          color: 'var(--wb-13)',
          border: '1px solid var(--wb-6)',
          borderRadius: 8,
          padding: 20,
          boxShadow: 'var(--shadow-4)',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
          fontFamily: '-apple-system, BlinkMacSystemFont, sans-serif',
        }}
      >
        <h2 id={titleId} style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>
          {t('editor.menu.about', 'About GazzolaLab')}
        </h2>

        <div
          style={{
            display: 'flex',
            gap: 14,
            alignItems: 'flex-start',
            fontSize: 13,
            lineHeight: 1.5,
            color: 'var(--wb-12)',
          }}
        >
          <BrandTile size={48} />
          <div style={{ minWidth: 0 }}>
            <div>{t('editor.about.basedOn', 'Based on Velxio')}</div>
            <div>{t('editor.about.author', 'Author:')} David Montero Crespo</div>
            <div>{t('editor.about.license', 'License:')} AGPLv3</div>
            <div>
              {t('editor.about.sourceCode', 'Source code:')}{' '}
              <a
                href={SOURCE_URL}
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: 'var(--color-accent-fg)', overflowWrap: 'anywhere' }}
              >
                {SOURCE_URL}
              </a>
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button
            ref={okRef}
            type="button"
            onClick={onClose}
            style={{
              padding: '7px 20px',
              fontSize: 13,
              fontWeight: 600,
              color: 'var(--color-action-primary-fg)',
              background: 'var(--color-action-primary)',
              border: 'none',
              borderRadius: 4,
              cursor: 'pointer',
              fontFamily: 'inherit',
            }}
          >
            OK
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
};
