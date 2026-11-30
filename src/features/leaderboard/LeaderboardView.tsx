import { useEffect, useMemo, useState } from 'react';
import { useStore } from '@nanostores/react';
import { getSupabaseClient } from '@lib/supabase';
import { toBanglaDigits } from '@lib/time';
import { $userStats, getRankInfo, hydrateClientApp } from '@stores/appStore';

interface LeaderboardRow {
  rank_position: number;
  display_name: string;
  username: string | null;
  exam_level: string;
  xp: number;
  streak_days: number;
  is_me: boolean;
}

const LEAGUE_TIERS = [
  { nameBn: 'ব্রোঞ্জ লিগ', minXp: 0, accent: '#b45309' },
  { nameBn: 'সিলভার লিগ', minXp: 300, accent: '#64748b' },
  { nameBn: 'গোল্ড লিগ', minXp: 1000, accent: '#d97706' },
  { nameBn: 'প্লাটিনাম লিগ', minXp: 2500, accent: '#0891b2' },
  { nameBn: 'ডায়মন্ড লিগ', minXp: 5000, accent: '#4f46e5' },
  { nameBn: 'কিংবদন্তি লিগ', minXp: 10000, accent: '#9333ea' },
] as const;

const FILTER_LEVELS = [
  { id: 'all', labelBn: 'সকল স্তর' },
  { id: 'hsc', labelBn: 'HSC' },
  { id: 'ssc', labelBn: 'SSC' },
  { id: 'admission', labelBn: 'ভর্তি পরীক্ষা' },
  { id: 'bcs', labelBn: 'BCS ও জব' },
] as const;

function getLeagueForXp(xp: number) {
  let active = LEAGUE_TIERS[0];
  for (const tier of LEAGUE_TIERS) {
    if (xp >= tier.minXp) active = tier;
  }
  return active;
}

export function LeaderboardView() {
  const stats = useStore($userStats);
  const [levelFilter, setLevelFilter] = useState<string>('all');
  const [rows, setRows] = useState<LeaderboardRow[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [cloudStatus, setCloudStatus] = useState<'connected' | 'unconfigured' | 'error'>('unconfigured');

  useEffect(() => {
    void hydrateClientApp();
  }, []);

  useEffect(() => {
    let active = true;

    async function fetchBoard() {
      const supabase = getSupabaseClient();
      if (!supabase) {
        if (active) {
          setCloudStatus('unconfigured');
          setRows([]);
          setLoading(false);
        }
        return;
      }

      setLoading(true);
      try {
        const { data, error } = await supabase.rpc('get_weekly_leaderboard', {
          p_exam_level: levelFilter === 'all' ? null : levelFilter,
          p_limit: 30,
        });

        if (!active) return;
        if (error) {
          setCloudStatus('error');
          setRows([]);
        } else {
          setCloudStatus('connected');
          setRows(Array.isArray(data) ? (data as LeaderboardRow[]) : []);
        }
      } catch {
        if (active) {
          setCloudStatus('error');
          setRows([]);
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    void fetchBoard();
    return () => {
      active = false;
    };
  }, [levelFilter]);

  const myLeague = useMemo(() => getLeagueForXp(stats.xp), [stats.xp]);
  const myRank = useMemo(() => getRankInfo(stats.xp), [stats.xp]);

  return (
    <div className="cq-shell">
      <section
        className="hub-hero"
        style={{ borderTopColor: myLeague.accent }}
      >
        <span className="hub-kicker" style={{ color: myLeague.accent }}>
          তোমার বর্তমান টিয়ার
        </span>
        <h1 className="hub-title">
          {myLeague.nameBn} — {myRank.titleBn}
        </h1>
        <p className="hub-desc">
          সার্ভার-ভেরিফায়েড XP ও স্ট্রিকের ভিত্তিতে লিডারবোর্ড আপডেট হয়। কোনো ফেক অ্যাকাউন্ট বা ক্লায়েন্ট-সাইড চিট এখানে গ্রহণ করা হয় না।
        </p>

        <div className="hub-actions-row">
          <span className="subject-pill is-live">
            তোমার XP: {toBanglaDigits(stats.xp)}
          </span>
          <span className="subject-pill">
            স্ট্রিক: {toBanglaDigits(stats.streakDays)} দিন
          </span>
          <a href="/analytics" className="secondary-btn">
            আমার অ্যানালিটিক্স
          </a>
          <a href="/planner" className="secondary-btn">
            স্টাডি প্ল্যানার
          </a>
        </div>
      </section>

      {/* League Tiers Strip */}
      <section className="ev-card cq-card" aria-label="লিগ টিয়ারসমূহ">
        <strong style={{ fontSize: '0.9rem' }}>৬টি প্রতিযোগিতামূলক লিগ টিয়ার</strong>
        <div className="cq-filter-strip">
          {LEAGUE_TIERS.map((tier) => {
            const unlocked = stats.xp >= tier.minXp;
            return (
              <span
                key={tier.nameBn}
                className={`cq-chip${unlocked ? ' is-active' : ''}`}
                style={unlocked ? { backgroundColor: tier.accent } : undefined}
              >
                {tier.nameBn} ({toBanglaDigits(tier.minXp)}+ XP)
              </span>
            );
          })}
        </div>
      </section>

      {/* Level Filter */}
      <div className="segmented-scroll" role="tablist" aria-label="লিডারবোর্ড স্তর ফিল্টার">
        {FILTER_LEVELS.map((lvl) => (
          <button
            key={lvl.id}
            type="button"
            role="tab"
            aria-selected={levelFilter === lvl.id}
            className={`chip-btn${levelFilter === lvl.id ? ' is-active' : ''}`}
            onClick={() => setLevelFilter(lvl.id)}
          >
            {lvl.labelBn}
          </button>
        ))}
      </div>

      {/* Live Cloud Cohort Table */}
      <section className="ev-card cq-card" aria-label="সাপ্তাহিক র‍্যাংকিং">
        <div className="section-header-row">
          <h2 className="section-title">শীর্ষ ৩০ শিক্ষার্থী</h2>
          <span className="section-meta">শীর্ষ ৫ -> প্রমোশন জোন</span>
        </div>

        {loading ? (
          <div className="empty-state-card">লিডারবোর্ড লোড হচ্ছে...</div>
        ) : cloudStatus === 'unconfigured' ? (
          <div className="empty-state-card">
            <p style={{ margin: '0 0 10px' }}>
              ক্লাউড লিডারবোর্ড সক্রিয় করতে <code>.env</code>-এ Supabase URL/Key ও <code>202611290003_public_leaderboard_rpc.sql</code> যুক্ত করো।
            </p>
            <div className="league-row is-me" style={{ textAlign: 'left' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span className="league-rank-badge">#১</span>
                <div>
                  <strong style={{ display: 'block', fontSize: '0.92rem' }}>
                    তুমি (লোকাল সেশন)
                  </strong>
                  <span style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                    {myLeague.nameBn} • স্ট্রিক {toBanglaDigits(stats.streakDays)} দিন
                  </span>
                </div>
              </div>
              <strong>{toBanglaDigits(stats.xp)} XP</strong>
            </div>
          </div>
        ) : cloudStatus === 'error' ? (
          <div className="empty-state-card">
            লাইভ লিডারবোর্ড এই মুহূর্তে লোড করা যায়নি। ইন্টারনেট সংযোগ বা SQL RPC (<code>get_weekly_leaderboard</code>) চেক করো।
          </div>
        ) : rows.length === 0 ? (
          <div className="empty-state-card">
            এই বিভাগে এখনো কোনো ভেরিফায়েড স্কোর জমা পড়েনি। প্রথম কুইজ দিয়ে শীর্ষ স্থান দখল করো!
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {rows.map((row) => {
              const tier = getLeagueForXp(row.xp);
              const isPromo = row.rank_position <= 5;
              return (
                <div
                  key={`${row.rank_position}-${row.username ?? row.display_name}`}
                  className={`league-row${row.is_me ? ' is-me' : ''}`}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <span
                      className="league-rank-badge"
                      style={
                        isPromo
                          ? {
                              background: 'var(--success-soft)',
                              color: 'var(--success)',
                            }
                          : undefined
                      }
                    >
                      #{toBanglaDigits(row.rank_position)}
                    </span>
                    <div>
                      <strong style={{ display: 'block', fontSize: '0.92rem' }}>
                        {row.display_name} {row.is_me ? '(তুমি)' : ''}
                      </strong>
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                        {tier.nameBn} • স্ট্রিক {toBanglaDigits(row.streak_days)} দিন
                      </span>
                    </div>
                  </div>

                  <strong style={{ fontSize: '0.92rem', whiteSpace: 'nowrap' }}>
                    {toBanglaDigits(row.xp)} XP
                  </strong>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
