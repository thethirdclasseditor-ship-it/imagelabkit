import { useEffect, useState } from 'react';
import { useStore } from '@nanostores/react';
import { BRAND } from '@config/brand';
import { DEFAULT_USER_STATS, getOfflineDb } from '@db/database';
import { getSoundEnabled, setSoundEnabled } from '@lib/localProgress';
import {
  exportMyDataRpc,
  getSupabaseClient,
  recordGuardianConsentRpc,
} from '@lib/supabase';
import {
  $theme,
  $userStats,
  applyTheme,
  hydrateClientApp,
  type ExamLevel,
  type HscGroup,
} from '@stores/appStore';

const GUARDIAN_CONSENT_VERSION = 'bd-pdpa-2026-v1';

export function SettingsAccountView() {
  const theme = useStore($theme);

  const [checkingAuth, setCheckingAuth] = useState<boolean>(true);
  const [supabaseReady, setSupabaseReady] = useState<boolean>(false);
  const [userId, setUserId] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState<string | null>(null);

  // Auth Form State
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [fullName, setFullName] = useState<string>('');
  const [isUnder18, setIsUnder18] = useState<boolean>(false);
  const [guardianConfirmed, setGuardianConfirmed] = useState<boolean>(false);
  const [authBusy, setAuthBusy] = useState<boolean>(false);
  const [authMsg, setAuthMsg] = useState<{ ok: boolean; text: string } | null>(
    null,
  );

  // Profile Editor State
  const [displayName, setDisplayName] = useState<string>('শিক্ষার্থী');
  const [profileLevel, setProfileLevel] = useState<ExamLevel>('hsc');
  const [profileGroup, setProfileGroup] = useState<HscGroup>('commerce');
  const [profileSaving, setProfileSaving] = useState<boolean>(false);
  const [profileMsg, setProfileMsg] = useState<string | null>(null);

  // Local Preferences
  const [soundOn, setSoundOn] = useState<boolean>(true);

  // PDPA Data Rights State
  const [exportBusy, setExportBusy] = useState<boolean>(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState<string>('');
  const [deleteBusy, setDeleteBusy] = useState<boolean>(false);
  const [dataRightsMsg, setDataRightsMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void hydrateClientApp();
    setSoundOn(getSoundEnabled());

    async function bootAuth() {
      const supabase = getSupabaseClient();
      if (!supabase) {
        if (active) {
          setSupabaseReady(false);
          setCheckingAuth(false);
        }
        return;
      }

      setSupabaseReady(true);
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!active) return;

      if (user) {
        setUserId(user.id);
        setUserEmail(user.email ?? null);

        const { data: prof } = await supabase
          .from('profiles')
          .select('display_name, exam_level, hsc_group, is_under_18')
          .eq('id', user.id)
          .maybeSingle();

        if (active && prof) {
          const p = prof as {
            display_name?: string;
            exam_level?: ExamLevel;
            hsc_group?: HscGroup;
            is_under_18?: boolean;
          };
          if (p.display_name) setDisplayName(p.display_name);
          if (p.exam_level) setProfileLevel(p.exam_level);
          if (p.hsc_group) setProfileGroup(p.hsc_group);
          if (typeof p.is_under_18 === 'boolean') setIsUnder18(p.is_under_18);
        }
      }

      if (active) setCheckingAuth(false);
    }

    void bootAuth();
    return () => {
      active = false;
    };
  }, []);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const supabase = getSupabaseClient();
    if (!supabase) return;

    if (authMode === 'signup' && isUnder18 && !guardianConfirmed) {
      setAuthMsg({
        ok: false,
        text: '১৮ বছরের কম বয়সীদের জন্য অভিভাবকের সম্মতি নিশ্চিত করা বাধ্যতামূলক (PDPA 2026)।',
      });
      return;
    }

    setAuthBusy(true);
    setAuthMsg(null);

    try {
      if (authMode === 'login') {
        const { data, error } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        if (error) {
          setAuthMsg({ ok: false, text: error.message });
          return;
        }
        setUserId(data.user.id);
        setUserEmail(data.user.email ?? null);
        setAuthMsg({ ok: true, text: '✓ সফলভাবে লগইন হয়েছে!' });
      } else {
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: {
            data: {
              full_name: fullName.trim() || 'শিক্ষার্থী',
            },
          },
        });
        if (error) {
          setAuthMsg({ ok: false, text: error.message });
          return;
        }

        if (data.session && data.user) {
          setUserId(data.user.id);
          setUserEmail(data.user.email ?? null);
          await recordGuardianConsentRpc(isUnder18, GUARDIAN_CONSENT_VERSION);
          setAuthMsg({
            ok: true,
            text: '✓ অ্যাকাউন্ট তৈরি হয়েছে এবং সম্মতি সংরক্ষিত হয়েছে!',
          });
        } else {
          setAuthMsg({
            ok: true,
            text: '✓ তোমার ইমেইলে ভেরিফিকেশন লিংক পাঠানো হয়েছে। কনফার্ম করে লগইন করো।',
          });
        }
      }
    } finally {
      setAuthBusy(false);
    }
  };

  const handleGoogleLogin = async () => {
    const supabase = getSupabaseClient();
    if (!supabase) return;
    setAuthBusy(true);
    setAuthMsg(null);

    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: `${window.location.origin}/settings`,
      },
    });
    if (error) {
      setAuthMsg({ ok: false, text: error.message });
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    const supabase = getSupabaseClient();
    if (supabase) {
      await supabase.auth.signOut();
    }
    setUserId(null);
    setUserEmail(null);
    setAuthMsg({ ok: true, text: 'সফলভাবে সাইন-আউট হয়েছে।' });
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const supabase = getSupabaseClient();
    if (!supabase || !userId) return;

    setProfileSaving(true);
    setProfileMsg(null);

    const { error } = await supabase
      .from('profiles')
      .update({
        display_name: displayName.trim().slice(0, 40) || 'শিক্ষার্থী',
        exam_level: profileLevel,
        hsc_group: profileGroup,
      })
      .eq('id', userId);

    setProfileSaving(false);
    if (error) {
      setProfileMsg(`ত্রুটি: ${error.message}`);
      return;
    }

    await recordGuardianConsentRpc(isUnder18, GUARDIAN_CONSENT_VERSION);
    setProfileMsg('✓ প্রোফাইল আপডেট হয়েছে!');
  };

  const handleToggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    setSoundEnabled(next);
  };

  /**
   * PDPA 2026 Right to Access & Portability (Sections 10–14):
   * Exports both Supabase cloud records (if signed in) and local Dexie offline study data as JSON.
   */
  const handleExportMyData = async () => {
    setExportBusy(true);
    setDataRightsMsg(null);

    try {
      const db = getOfflineDb();
      const localExport = db
        ? {
            userStats: await db.userStats.toArray(),
            mistakeBank: await db.mistakeBank.toArray(),
            fsrsCards: await db.fsrsCards.toArray(),
            cqProgress: await db.cqProgress.toArray(),
            dailySprints: await db.dailySprints.toArray(),
            chapterMastery: await db.chapterMastery.toArray(),
            studyPlans: await db.studyPlans.toArray(),
          }
        : null;

      let cloudExport: Record<string, unknown> | null = null;
      if (userId) {
        const res = await exportMyDataRpc();
        if (!res.error) cloudExport = res.data;
      }

      const bundle = {
        platform: BRAND.nameEn,
        exportedAt: new Date().toISOString(),
        cloudData: cloudExport,
        offlineDeviceData: localExport,
      };

      const blob = new Blob([JSON.stringify(bundle, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${BRAND.nameEn.toLowerCase()}-my-data-${new Date()
        .toISOString()
        .slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);

      setDataRightsMsg('✓ তোমার সম্পূর্ণ ডেটা JSON ফাইল হিসেবে ডাউনলোড হয়েছে।');
    } catch {
      setDataRightsMsg('ডেটা এক্সপোর্ট করতে সমস্যা হয়েছে।');
    } finally {
      setExportBusy(false);
    }
  };

  /**
   * PDPA 2026 Right to Erasure:
   * Wipes server-side profile/attempts via RPC + clears local Dexie DB + signs out.
   */
  const handleDeleteAllData = async () => {
    if (deleteConfirmText.trim().toUpperCase() !== 'DELETE') return;
    setDeleteBusy(true);
    setDataRightsMsg(null);

    try {
      const supabase = getSupabaseClient();
      if (supabase && userId) {
        const { error } = await supabase.rpc('delete_my_account_data');
        if (error) {
          setDataRightsMsg(`ক্লাউড ডেটা মুছতে ত্রুটি: ${error.message}`);
          setDeleteBusy(false);
          return;
        }
        await supabase.auth.signOut();
      }

      const db = getOfflineDb();
      if (db) {
        await Promise.all([
          db.userStats.clear(),
          db.chapterCache.clear(),
          db.mistakeBank.clear(),
          db.fsrsCards.clear(),
          db.cqProgress.clear(),
          db.dailySprints.clear(),
          db.chapterMastery.clear(),
          db.studyPlans.clear(),
          db.syncQueue.clear(),
        ]);
      }

      try {
        window.localStorage.removeItem(BRAND.legacyExamVerseKey);
      } catch {
        // Ignore storage restrictions
      }

      $userStats.set(DEFAULT_USER_STATS);
      setUserId(null);
      setUserEmail(null);
      setDeleteConfirmText('');
      setDataRightsMsg(
        '✓ তোমার প্রোফাইল, অনুশীলনের ইতিহাস এবং ডিভাইসের সব ডেটা স্থায়ীভাবে মুছে ফেলা হয়েছে।',
      );
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <div className="cq-shell">
      <section className="hub-hero">
        <span className="hub-kicker">অ্যাকাউন্ট, প্রিফারেন্স ও প্রাইভেসি অধিকার</span>
        <h1 className="hub-title">সেটিংস ও ডেটা কন্ট্রোল</h1>
        <p className="hub-desc">
          আমরা কখনোই তোমার NID, ফোন নম্বর বা বাড়ির ঠিকানা সংগ্রহ করি না। তোমার প্রোফাইল, ক্লাউড সিঙ্ক এবং ডেটা অধিকার সম্পূর্ণ তোমার নিয়ন্ত্রণে।
        </p>
      </section>

      {/* 1. Account & Authentication */}
      <section className="ev-card cq-card" aria-label="অ্যাকাউন্ট ও লগইন">
        <h2 className="section-title">অ্যাকাউন্ট ও ক্লাউড সিঙ্ক</h2>

        {checkingAuth ? (
          <p className="hub-desc">সেশন যাচাই হচ্ছে...</p>
        ) : !supabaseReady ? (
          <p className="hub-desc">
            বর্তমানে অফলাইন মোড সক্রিয় আছে। ক্লাউড অ্যাকাউন্ট চালু করতে <code>.env</code>-এ Supabase URL ও Key যুক্ত করো।
          </p>
        ) : userId ? (
          <form className="cq-shell" onSubmit={(e) => void handleSaveProfile(e)}>
            <div className="cq-card-head">
              <span className="status-pill is-ok">লগইন আছে: {userEmail}</span>
              <button
                type="button"
                className="secondary-btn"
                onClick={() => void handleSignOut()}
              >
                সাইন-আউট
              </button>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                gap: '10px',
              }}
            >
              <div className="admin-field-group">
                <label htmlFor="prof-name" className="admin-label">
                  ডিসপ্লে নাম (নিকনেম)
                </label>
                <input
                  id="prof-name"
                  type="text"
                  required
                  maxLength={40}
                  className="admin-input"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                />
              </div>

              <div className="admin-field-group">
                <label htmlFor="prof-level" className="admin-label">
                  পরীক্ষার স্তর
                </label>
                <select
                  id="prof-level"
                  className="admin-select"
                  value={profileLevel}
                  onChange={(e) =>
                    setProfileLevel(e.target.value as ExamLevel)
                  }
                >
                  <option value="hsc">HSC</option>
                  <option value="ssc">SSC</option>
                  <option value="admission">ভর্তি পরীক্ষা</option>
                  <option value="bcs">BCS ও জব</option>
                </select>
              </div>

              {profileLevel === 'hsc' && (
                <div className="admin-field-group">
                  <label htmlFor="prof-group" className="admin-label">
                    HSC বিভাগ
                  </label>
                  <select
                    id="prof-group"
                    className="admin-select"
                    value={profileGroup}
                    onChange={(e) =>
                      setProfileGroup(e.target.value as HscGroup)
                    }
                  >
                    <option value="commerce">ব্যবসায় শিক্ষা</option>
                    <option value="science">বিজ্ঞান</option>
                    <option value="humanities">মানবিক</option>
                  </select>
                </div>
              )}
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              <button
                type="submit"
                className="primary-btn"
                disabled={profileSaving}
              >
                {profileSaving ? 'সেভ হচ্ছে...' : 'প্রোফাইল সেভ করো'}
              </button>
              <a href="/admin" className="secondary-btn">
                অ্যাডমিন স্টুডিও
              </a>
            </div>

            {profileMsg && (
              <p style={{ margin: 0, fontWeight: 700, fontSize: '0.86rem', color: 'var(--success)' }}>
                {profileMsg}
              </p>
            )}
          </form>
        ) : (
          <form className="cq-shell" onSubmit={(e) => void handleAuthSubmit(e)}>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button
                type="button"
                className={`chip-btn${authMode === 'login' ? ' is-active' : ''}`}
                onClick={() => {
                  setAuthMode('login');
                  setAuthMsg(null);
                }}
              >
                লগইন
              </button>
              <button
                type="button"
                className={`chip-btn${authMode === 'signup' ? ' is-active' : ''}`}
                onClick={() => {
                  setAuthMode('signup');
                  setAuthMsg(null);
                }}
              >
                নতুন অ্যাকাউন্ট
              </button>
            </div>

            {authMode === 'signup' && (
              <div className="admin-field-group">
                <label htmlFor="auth-name" className="admin-label">
                  তোমার নাম বা নিকনেম
                </label>
                <input
                  id="auth-name"
                  type="text"
                  required
                  maxLength={40}
                  className="admin-input"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="যেমন: রাফি"
                />
              </div>
            )}

            <div className="admin-field-group">
              <label htmlFor="auth-email" className="admin-label">
                ইমেইল
              </label>
              <input
                id="auth-email"
                type="email"
                required
                className="admin-input"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
              />
            </div>

            <div className="admin-field-group">
              <label htmlFor="auth-pass" className="admin-label">
                পাসওয়ার্ড (ন্যূনতম ৬ অক্ষর)
              </label>
              <input
                id="auth-pass"
                type="password"
                required
                minLength={6}
                className="admin-input"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>

            {/* Bangladesh PDPA 2026 Under-18 Guardian Consent Check */}
            {authMode === 'signup' && (
              <div
                className="ev-card"
                style={{
                  padding: '12px',
                  background: 'var(--bg-surface-soft)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                }}
              >
                <label style={{ display: 'flex', gap: '8px', alignItems: 'flex-start', fontSize: '0.86rem' }}>
                  <input
                    type="checkbox"
                    checked={isUnder18}
                    onChange={(e) => setIsUnder18(e.target.checked)}
                    style={{ marginTop: '3px' }}
                  />
                  <span>আমার বয়স ১৮ বছরের নিচে (SSC / HSC শিক্ষার্থী)</span>
                </label>

                {isUnder18 && (
                  <label style={{ display: 'flex', gap: '8px', alignItems: 'flex-start', fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
                    <input
                      type="checkbox"
                      checked={guardianConfirmed}
                      onChange={(e) => setGuardianConfirmed(e.target.checked)}
                      style={{ marginTop: '3px' }}
                    />
                    <span>
                      আমার মা-বাবা বা বৈধ অভিভাবক {BRAND.nameBn}-এ পড়াশোনার জন্য অ্যাকাউন্ট তৈরিতে সম্মতি দিয়েছেন।
                    </span>
                  </label>
                )}
              </div>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              <button type="submit" className="primary-btn" disabled={authBusy}>
                {authBusy
                  ? 'অপেক্ষা করো...'
                  : authMode === 'login'
                    ? 'ইমেইল দিয়ে লগইন করো'
                    : 'অ্যাকাউন্ট তৈরি করো'}
              </button>
              <button
                type="button"
                className="secondary-btn"
                disabled={authBusy}
                onClick={() => void handleGoogleLogin()}
              >
                Google দিয়ে চালিয়ে যাও
              </button>
            </div>

            {authMsg && (
              <p
                style={{
                  margin: 0,
                  fontWeight: 700,
                  fontSize: '0.86rem',
                  color: authMsg.ok ? 'var(--success)' : 'var(--danger)',
                }}
              >
                {authMsg.text}
              </p>
            )}
          </form>
        )}
      </section>

      {/* 2. App Preferences & Accessibility */}
      <section className="ev-card cq-card" aria-label="অ্যাপ প্রিফারেন্স">
        <h2 className="section-title">ডিসপ্লে ও সাউন্ড</h2>
        <div className="hub-actions-row" style={{ marginTop: 0 }}>
          <button
            type="button"
            className={`chip-btn${theme === 'light' ? ' is-active' : ''}`}
            onClick={() => applyTheme('light')}
          >
            লাইট মোড
          </button>
          <button
            type="button"
            className={`chip-btn${theme === 'dark' ? ' is-active' : ''}`}
            onClick={() => applyTheme('dark')}
          >
            ডার্ক মোড
          </button>
          <button
            type="button"
            className={`chip-btn${soundOn ? ' is-active' : ''}`}
            onClick={handleToggleSound}
            aria-pressed={soundOn}
          >
            {soundOn ? '🔊 কুইজ সাউন্ড চালু' : '🔇 কুইজ সাউন্ড বন্ধ'}
          </button>
        </div>
      </section>

      {/* 3. Bangladesh PDPA 2026 Data Rights (Export & Permanent Erasure) */}
      <section className="ev-card cq-card" aria-label="প্রাইভেসি ও ডেটা অধিকার">
        <h2 className="section-title">আমার ডেটা ও প্রাইভেসি অধিকার (PDPA 2026)</h2>
        <p className="hub-desc">
          যেকোনো সময় তোমার সব অনুশীলনের তথ্য JSON ফাইলে ডাউনলোড করতে পারো অথবা তোমার ক্লাউড ও ডিভাইসের সব ডেটা স্থায়ীভাবে মুছে ফেলতে পারো।
        </p>

        <div className="hub-actions-row" style={{ marginTop: 0 }}>
          <button
            type="button"
            className="secondary-btn"
            disabled={exportBusy}
            onClick={() => void handleExportMyData()}
          >
            {exportBusy ? 'তৈরি হচ্ছে...' : 'আমার সব ডেটা এক্সপোর্ট করো (JSON)'}
          </button>
          <a href="/privacy" className="secondary-btn">
            প্রাইভেসি পলিসি পড়ো
          </a>
        </div>

        <div
          style={{
            marginTop: '8px',
            paddingTop: '12px',
            borderTop: '1px solid var(--border-subtle)',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
          }}
        >
          <strong style={{ fontSize: '0.88rem', color: 'var(--danger)' }}>
            স্থায়ীভাবে ডেটা ও অ্যাকাউন্ট মুছে ফেলো
          </strong>
          <p className="hub-desc">
            নিশ্চিত করতে নিচের ঘরে <code>DELETE</code> লিখে বাটনে ক্লিক করো। এই কাজটি আর ফিরিয়ে আনা যাবে না।
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
            <input
              type="text"
              className="admin-input"
              style={{ maxWidth: '220px' }}
              value={deleteConfirmText}
              onChange={(e) => setDeleteConfirmText(e.target.value)}
              placeholder="DELETE লিখো"
              aria-label="স্থায়ী ডিলিশন নিশ্চিতকরণ"
            />
            <button
              type="button"
              className="danger-btn"
              disabled={
                deleteBusy || deleteConfirmText.trim().toUpperCase() !== 'DELETE'
              }
              onClick={() => void handleDeleteAllData()}
            >
              {deleteBusy ? 'মুছে ফেলা হচ্ছে...' : 'সব ডেটা স্থায়ীভাবে মুছো'}
            </button>
          </div>
        </div>

        {dataRightsMsg && (
          <p
            style={{
              margin: 0,
              fontWeight: 700,
              fontSize: '0.86rem',
              color: 'var(--success)',
            }}
          >
            {dataRightsMsg}
          </p>
        )}
      </section>
    </div>
  );
}
