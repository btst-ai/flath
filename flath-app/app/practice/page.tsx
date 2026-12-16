"use client";

import { useEffect, useState, useRef, useCallback, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { motion } from "framer-motion";
import { Check, X, HelpCircle, StopCircle, Star, Archive, Edit2, Copy, Search, BookOpen, SkipForward } from "lucide-react";
import { toast } from "sonner";
import { submitSessionAttempts, getLastAttemptOutcomes, getModalityFailureCounts } from "@/app/actions/session";
import { EditWordModal, getDifficultyFromRank } from "@/components/EditWordModal";
import { InSessionVaultDrawer } from "@/components/InSessionVaultDrawer";
import { interestScoreDelta } from "@/lib/interestScore";
import {
  filterSuccessfulWords,
  filterWordsReviewedInLast24Hours,
  isMistakeReviewSet,
  sampleMistakeReviewWords,
  type MistakeReviewSet,
} from "@/lib/mistakeReview";
import {
  fetchUserWords,
  getMistakeReviewWords,
  sortSoloPriority,
  randomShuffle,
  assignTracks,
  computeProdProbability,
  type SessionWord,
  type UserSetting,
} from "@/lib/sessionQueue";

function PracticeSession() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const packId = searchParams.get("pack_id");
  const wordIdsParam = searchParams.get("word_ids");
  const mode = searchParams.get("mode");
  const mistakeSetParam = searchParams.get("mistake_set");
  const mistakeReviewSet: MistakeReviewSet = isMistakeReviewSet(mistakeSetParam)
    ? mistakeSetParam
    : "recent";
  const limit = Math.min(50, Math.max(1, parseInt(searchParams.get("limit") || "25", 10)));
  const preserveOrder =
    searchParams.get("preserve_order") === "1" ||
    searchParams.get("preserve_order") === "true";
  const excludeSuccessful =
    searchParams.get("exclude_successful") === "1" ||
    searchParams.get("exclude_successful") === "true";
  const excludeReviewedToday =
    searchParams.get("exclude_today") === "1" ||
    searchParams.get("exclude_today") === "true";
  
  const [isAuthChecking, setIsAuthChecking] = useState(true);
  const [userId, setUserId] = useState<string | null>(null);

  const [queue, setQueue] = useState<SessionWord[]>([]);
  const [totalSessionSize, setTotalSessionSize] = useState(0);
  const [masteredCount, setMasteredCount] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  
  // Stats
  const [attempts, setAttempts] = useState<any[]>([]);
  const [isFinished, setIsFinished] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  
  const [sessionWords, setSessionWords] = useState<SessionWord[]>([]);

  // Card state
  const [flipped, setFlipped] = useState(false);
  // Ref that holds the card currently painted on the visible faces.
  // Updated only AFTER the flip has settled to false so the front never
  // shows next-card data early and the back never re-renders stale answer text.
  const displayWordRef = useRef<SessionWord | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [currentInterestToggle, setCurrentInterestToggle] = useState<string>("none");
  const [isUpdatingInterest, setIsUpdatingInterest] = useState(false);
  const [editingWord, setEditingWord] = useState<any | null>(null);
  const [skippedCards, setSkippedCards] = useState<Set<string>>(new Set());
  const [isReviewingSkippedCard, setIsReviewingSkippedCard] = useState(false);

  // In-session vault drawer — purely additive; never touches queue/attempts/timers
  const [isVaultDrawerOpen, setIsVaultDrawerOpen] = useState(false);

  // Phase 3: progress tracking
  const [seenWordIds, setSeenWordIds] = useState<Set<string>>(new Set());
  const [mehWordIds, setMehWordIds] = useState<Set<string>>(new Set());
  const [iteration, setIteration] = useState(1);
  const [showIterationSplash, setShowIterationSplash] = useState(false);
  const [passStartIds, setPassStartIds] = useState<string[]>([]);
  const [firstAttemptOutcome, setFirstAttemptOutcome] = useState<Record<string, "know" | "meh" | "forgot">>({});
  const [sessionStartTs, setSessionStartTs] = useState<string>("");

  // Phase 3: 5s retention intercept after a miss
  const [isLockedUntil, setIsLockedUntil] = useState<number>(0);
  const [nowTick, setNowTick] = useState<number>(0);
  const isLocked = nowTick < isLockedUntil;

  // Phase 3: prior-attempt outcomes for the recap 🎉 marker
  const [priorOutcomes, setPriorOutcomes] = useState<Record<string, "know" | "meh" | "forgot">>({});

  // Accessibility: live-region message for screen readers
  const [liveMessage, setLiveMessage] = useState("");

  // Background batched save: cursor tracking how many attempts have already
  // been flushed to the DB. A useRef (not state) so reads inside async callbacks
  // are always synchronous and never stale.
  const flushedCountRef = useRef(0);

  // Guards against concurrent background flushes that would produce overlapping
  // slices and duplicate attempts_history inserts. True while a flush is in
  // flight; reset to false in the .finally() handler and at session reset points.
  const isFlushingRef = useRef(false);
  const isUpdatingInterestRef = useRef(false);

  // Ref mirror of the attempts state so handleEndSession (called from setTimeout
  // callbacks) always sees the complete list — setAttempts is async and the
  // closure may capture a stale value when the queue empties on the final card.
  const attemptsRef = useRef<any[]>([]);

  useEffect(() => {
    if (isLockedUntil === 0) return;
    const id = setInterval(() => setNowTick(Date.now()), 200);
    return () => clearInterval(id);
  }, [isLockedUntil]);

  // Live region: announce card flip to screen readers
  useEffect(() => {
    if (flipped) {
      setLiveMessage("Answer revealed");
    }
  }, [flipped]);

  // Live region: announce iteration advance to screen readers
  useEffect(() => {
    if (iteration > 1) {
      setLiveMessage(`Review ${iteration}`);
    }
  }, [iteration]);

  const handleSkip = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (queue.length <= 1 || isLocked) return;
    const currentWord = queue[0];

    setFlipped(false);
    setTimeout(() => {
      setQueue(prev => {
        if (prev.length === 0) return prev;
        const [head, ...rest] = prev;
        const newQueue = [...rest, head];

        setPassStartIds(passIds => {
          const filtered = passIds.filter(id => id !== head.word_id);
          if (filtered.length === 0) {
            // This was the last card of the pass — start next pass with the deferred card
            setIteration(i => i + 1);
            setShowIterationSplash(true);
            setSeenWordIds(new Set());
            setMehWordIds(new Set());
            return newQueue.map(w => w.word_id);
          }
          return filtered;
        });

        return newQueue;
      });
    }, 150);
  };

  const handleInterest = async (e: React.MouseEvent, interaction: "fav" | "up" | "down" | "archive") => {
    e.stopPropagation();
    if (queue.length === 0 || !userId || isUpdatingInterestRef.current) return;
    if (isLocked) return;

    const currentWord = queue[0];
    const previousToggle = currentInterestToggle;
    isUpdatingInterestRef.current = true;
    setIsUpdatingInterest(true);
    setCurrentInterestToggle(interaction);

    try {
      const { error } = await supabase.rpc("adjust_word_heat", {
        p_word_id: currentWord.word_id,
        p_interaction: interaction,
      });
      if (error) throw error;

      const delta = interestScoreDelta(interaction);
      const applyInteraction = (word: SessionWord): SessionWord => word.word_id !== currentWord.word_id
        ? word
        : {
            ...word,
            interest_score: word.interest_score + delta,
            ...(interaction === "fav" ? { is_fav: true } : {}),
            ...(interaction === "archive" ? { is_archived: true } : {}),
          };
      setQueue(prev => prev.map(applyInteraction));
      setSessionWords(prev => prev.map(applyInteraction));

      if (interaction === "down") {
        // "Show less": Mark as skipped, but force review first.
        setIsReviewingSkippedCard(true);
      }
    } catch (error) {
      console.error("[practice] failed to update word heat", error);
      setCurrentInterestToggle(previousToggle);
      toast.error("Failed to update word heat");
    } finally {
      isUpdatingInterestRef.current = false;
      setIsUpdatingInterest(false);
    }
  };

  const fetchSessionData = useCallback(async () => {
    if (!userId) return;
    setIsLoading(true);

    let words;
    if (mode === "mistakes") {
      try {
        words = await getMistakeReviewWords(userId, mistakeReviewSet);
      } catch (error) {
        console.error("[practice] failed to load mistake review words", error);
        toast.error("Failed to load mistake review words");
        setQueue([]);
        setSessionWords([]);
        setTotalSessionSize(0);
        setIsLoading(false);
        return;
      }
    } else {
      const idsFromParam = wordIdsParam ? wordIdsParam.split(",").filter(Boolean) : [];
      words = await fetchUserWords(
        userId,
        packId,
        idsFromParam.length > 0 ? idsFromParam : null,
      );
    }

    // Apply exclude_successful filter if enabled (all modes)
    let filteredWords = words;
    if (excludeSuccessful) {
      filteredWords = filterSuccessfulWords(filteredWords);
    }

    // Apply the optional rolling 24-hour exclusion.
    if (excludeReviewedToday) {
      filteredWords = filterWordsReviewedInLast24Hours(filteredWords);
    }

    let ordered: UserSetting[];
    const idsFromParam = wordIdsParam ? wordIdsParam.split(",").filter(Boolean) : [];
    if (preserveOrder && idsFromParam.length > 0) {
      const byId = new Map(filteredWords.map((w) => [w.word_id, w]));
      ordered = idsFromParam
        .map((id) => byId.get(id))
        .filter((w): w is UserSetting => w != null);
    } else if (mode === "random") {
      ordered = randomShuffle(filteredWords);
    } else if (mode === "smart") {
      ordered = sortSoloPriority(filteredWords);
    } else if (mode === "mistakes" && mistakeReviewSet !== "recent") {
      ordered = sampleMistakeReviewWords(filteredWords, limit);
    } else if (mode === "mistakes") {
      ordered = sortSoloPriority(filteredWords);
    } else {
      ordered = sortSoloPriority(filteredWords);
    }

    const { prodFailures, recFailures } = await getModalityFailureCounts(userId, 14);
    const pProd = computeProdProbability(prodFailures, recFailures);
    const sessionWords = assignTracks(ordered.slice(0, limit), "mixed", pProd);

    setQueue(sessionWords);
    setSessionWords(sessionWords);
    setTotalSessionSize(sessionWords.length);
    setMasteredCount(0);
    setSeenWordIds(new Set());
    setIteration(1);
    setPassStartIds(sessionWords.map(w => w.word_id));
    setFirstAttemptOutcome({});
    setSessionStartTs(new Date().toISOString());
    // Reset all flush-tracking refs so an in-place param change can't cause
    // handleEndSession to re-submit a prior session's attempts.
    flushedCountRef.current = 0;
    isFlushingRef.current = false;
    attemptsRef.current = [];
    setAttempts([]);
    setIsLoading(false);
  }, [userId, packId, wordIdsParam, mode, mistakeReviewSet, limit, preserveOrder, excludeSuccessful, excludeReviewedToday]);

  useEffect(() => {
    supabase.auth.getUser().then(({ data, error }) => {
      if (error || !data.user) {
        router.replace("/login");
      } else {
        setUserId(data.user.id);
        setIsAuthChecking(false);
      }
    });
  }, [router]);

  useEffect(() => {
    if (userId) {
      fetchSessionData();
    }
  }, [userId, fetchSessionData]);

  // Timer
  useEffect(() => {
    if (isAuthChecking || isLoading || queue.length === 0 || isFinished) return;
    const interval = setInterval(() => {
      setElapsedSeconds(s => s + 1);
    }, 1000);
    return () => clearInterval(interval);
  }, [isAuthChecking, isLoading, queue.length, isFinished]);

  const formatTime = (seconds: number) => {
    const m = Math.floor(seconds / 60).toString().padStart(2, "0");
    const s = (seconds % 60).toString().padStart(2, "0");
    return `${m}:${s}`;
  };

  const handleAction = async (outcome: "know" | "meh" | "forgot") => {
    if (queue.length === 0) return;
    if (isUpdatingInterestRef.current) return;
    if (isLocked) return;
    const currentWord = queue[0];

    // Log attempt — build locally so we can read the new total synchronously
    // (setAttempts is async and the closure captures the pre-update value).
    const newAttempt = {
      word_id: currentWord.word_id,
      mode: currentWord.track,
      outcome,
      interest_interaction: currentInterestToggle,
    };
    const nextAttempts = [...attempts, newAttempt];
    setAttempts(nextAttempts);
    attemptsRef.current = nextAttempts;

    // Background batch flush: every 5 new attempts fire-and-forget to the DB.
    // flushedCountRef tracks how many have already been sent successfully.
    // isFlushingRef prevents a second concurrent flush from slicing the same
    // range — only one flush is in-flight at a time. The cursor is advanced
    // OPTIMISTICALLY before the network call so subsequent cards see the updated
    // lower bound and never re-slice an already-dispatched range. On failure the
    // cursor is rolled back so handleEndSession will retry that slice.
    if (userId && !isFlushingRef.current && nextAttempts.length - flushedCountRef.current >= 5) {
      const sliceStart = flushedCountRef.current;
      const targetCursor = nextAttempts.length;
      const slice = nextAttempts.slice(sliceStart);
      isFlushingRef.current = true;
      flushedCountRef.current = targetCursor; // optimistic advance
      submitSessionAttempts(userId, slice)
        .then((res) => {
          if (res && 'error' in res) {
            console.error("[practice] background flush failed", res.error);
            flushedCountRef.current = sliceStart; // roll back so end-session retries
          }
        })
        .catch((err) => {
          console.error("[practice] background flush error", err);
          flushedCountRef.current = sliceStart; // roll back so end-session retries
        })
        .finally(() => {
          isFlushingRef.current = false;
        });
    }

    // Track first-attempt outcome per word this session
    setFirstAttemptOutcome(prev => prev[currentWord.word_id] ? prev : { ...prev, [currentWord.word_id]: outcome });
    setSeenWordIds(prev => prev.has(currentWord.word_id) ? prev : new Set(prev).add(currentWord.word_id));
    setMehWordIds(prev => {
      const next = new Set(prev);
      if (outcome === 'meh') next.add(currentWord.word_id);
      else next.delete(currentWord.word_id);
      return next;
    });

    setCurrentInterestToggle("none");

    const advanceMissQueue = () => {
      setQueue(prev => {
        const rest = prev.slice(1);
        const filtered = rest.filter(w => !skippedCards.has(w.word_id));
        const newQueue = filtered.length > 0 ? [...filtered, currentWord] : [currentWord];
        // Iteration tracking: if the card we just answered was the last of the
        // current pass, the new queue IS the next pass.
        setPassStartIds(passIds => {
          if (passIds.length === 0) return newQueue.map(w => w.word_id);
          const isLastOfPass = passIds[passIds.length - 1] === currentWord.word_id;
          if (isLastOfPass) {
            setIteration(i => i + 1);
            setShowIterationSplash(true);
            // Reset per-pass pill categorization so recycled cards count as
            // ⚫ Not Seen in the new review cycle. masteredCount and
            // firstAttemptOutcome are intentionally left intact.
            setSeenWordIds(new Set());
            setMehWordIds(new Set());
            return newQueue.map(w => w.word_id);
          }
          return passIds;
        });
        if (newQueue.length === 0) {
          handleEndSession(true);
        }
        return newQueue;
      });
    };

    // If this was a "Show less" review, add to skipped set after response is recorded
    if (isReviewingSkippedCard) {
      setSkippedCards(prev => new Set([...prev, currentWord.word_id]));
      setIsReviewingSkippedCard(false);
      // Always skip to next card (don't put skipped card back in queue)
      setFlipped(false);
      setTimeout(() => {
        setQueue(prev => {
          const next = prev.slice(1);
          if (queue.length === 1) {
            handleEndSession(true);
          }
          return next;
        });
      }, 150);
    } else if (outcome === "know") {
      setFlipped(false);
      // Remove from queue
      setTimeout(() => {
        setQueue(prev => prev.slice(1));
        setMasteredCount(c => c + 1);
        setMehWordIds(prev => { const next = new Set(prev); next.delete(currentWord.word_id); return next; });
        // Iteration: if we just removed the last id of the current pass, bump
        setPassStartIds(passIds => {
          if (passIds.length === 0) return passIds;
          const isLastOfPass = passIds[passIds.length - 1] === currentWord.word_id;
          if (isLastOfPass) {
            setIteration(i => i + 1);
            setShowIterationSplash(true);
            // Reset per-pass pill categorization so recycled cards count as
            // ⚫ Not Seen in the new review cycle. masteredCount and
            // firstAttemptOutcome are intentionally left intact.
            setSeenWordIds(new Set());
            setMehWordIds(new Set());
            // The next pass is whatever remains
            return queue.slice(1).map(w => w.word_id);
          }
          return passIds;
        });
        if (queue.length === 1) {
          handleEndSession(true); // Last item was popped
        }
      }, 150);
    } else {
      // Miss path: 5-second retention intercept. Keep card flipped, lock buttons.
      setIsLockedUntil(Date.now() + 5000);
      setNowTick(Date.now());
      setTimeout(() => {
        setFlipped(false);
        setIsLockedUntil(0);
        setTimeout(() => { advanceMissQueue(); }, 150);
      }, 5000);
    }
  };

  const handleEndSession = async (finishedNormally = false) => {
    setIsFinished(true);
    if (!finishedNormally) {
      // Manual end
    }

    // Fetch prior-attempt outcomes BEFORE inserting this session's attempts,
    // so the lookup window cleanly excludes them. sessionStartTs was captured
    // before any cards were shown.
    if (userId && sessionStartTs && sessionWords.length > 0) {
      try {
        const map = await getLastAttemptOutcomes(
          userId,
          sessionWords.map(w => w.word_id),
          sessionStartTs,
        );
        setPriorOutcomes(map);
      } catch (e) {
        console.error("[practice] getLastAttemptOutcomes failed", e);
      }
    }

    // Flush only the un-flushed remainder (attempts already batched-saved are
    // not re-sent). flushedCountRef.current is the exclusive lower bound.
    // Use attemptsRef.current (not the attempts state) because this function
    // is called from setTimeout callbacks where the state closure may be stale.
    const remainder = attemptsRef.current.slice(flushedCountRef.current);
    if (remainder.length > 0 && userId) {
      setIsSaving(true);
      await submitSessionAttempts(userId, remainder);
      flushedCountRef.current = attemptsRef.current.length;
      setIsSaving(false);
    }
  };

  if (isAuthChecking || isLoading) {
    return (
      <main className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="w-6 h-6 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
      </main>
    );
  }

  if (isFinished) {
    const accuracy = attempts.length > 0
      ? Math.round((attempts.filter(a => a.outcome === 'know').length / attempts.length) * 100)
      : 0;

    // Build per-word stats from attempts
    const wordStats: Record<string, { forgot: number; meh: number; know: number }> = {};
    for (const a of attempts) {
      if (!wordStats[a.word_id]) wordStats[a.word_id] = { forgot: 0, meh: 0, know: 0 };
      if (a.outcome === 'forgot') wordStats[a.word_id].forgot++;
      else if (a.outcome === 'meh') wordStats[a.word_id].meh++;
      else wordStats[a.word_id].know++;
    }

    const recapRows = sessionWords
      .map(sw => ({ sw, stats: wordStats[sw.word_id] || { forgot: 0, meh: 0, know: 0 } }))
      .sort((a, b) => b.stats.forgot - a.stats.forgot || b.stats.meh - a.stats.meh);

    return (
      <main className="min-h-screen bg-gray-50 p-6">
        <EditWordModal
          isOpen={!!editingWord}
          onClose={() => setEditingWord(null)}
          word={editingWord}
          onSuccess={() => setEditingWord(null)}
        />
        <div className="max-w-2xl mx-auto">
          {/* Header */}
          <div className="bg-white rounded-3xl shadow-sm border border-gray-200 p-8 text-center mb-6">
            <div className="w-14 h-14 bg-green-100 text-green-600 rounded-full flex items-center justify-center mx-auto mb-4">
              <Check className="w-7 h-7" />
            </div>
            <h2 className="text-2xl font-extrabold text-gray-900 mb-4">Session Complete!</h2>
            <div className="flex justify-center gap-8 text-gray-600 mb-6">
              <div><div className="text-2xl font-bold text-gray-900">{formatTime(elapsedSeconds)}</div><div className="text-xs uppercase tracking-wide text-gray-400">Time</div></div>
              <div><div className="text-2xl font-bold text-gray-900">{attempts.length}</div><div className="text-xs uppercase tracking-wide text-gray-400">Cards Seen</div></div>
              <div><div className="text-2xl font-bold text-gray-900">{accuracy}%</div><div className="text-xs uppercase tracking-wide text-gray-400">Accuracy</div></div>
            </div>
            {isSaving ? (
              <div className="text-blue-500 font-medium flex items-center justify-center gap-2">
                <div className="w-4 h-4 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
                Saving Progress...
              </div>
            ) : (
              <div className="flex gap-3">
                <button
                  onClick={() => {
                    setQueue([]); setTotalSessionSize(0); setMasteredCount(0);
                    setAttempts([]); attemptsRef.current = []; setIsFinished(false); setElapsedSeconds(0);
                    flushedCountRef.current = 0; isFlushingRef.current = false;
                    fetchSessionData();
                  }}
                  className="flex-1 px-5 py-3 bg-green-600 text-white rounded-xl font-semibold hover:bg-green-700 transition"
                >
                  New Session
                </button>
                <button
                  onClick={() => router.push("/")}
                  className="flex-1 px-5 py-3 bg-gray-900 text-white rounded-xl font-semibold hover:bg-gray-800 transition"
                >
                  Dashboard
                </button>
              </div>
            )}
          </div>

          {/* Word recap list */}
          <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
            <div className="px-5 py-3 border-b border-gray-100 bg-gray-50 flex items-center justify-between">
              <span className="text-sm font-bold text-gray-700 uppercase tracking-wide">Session Words</span>
              <span className="text-xs text-gray-400">{recapRows.length} words · sorted by mistakes</span>
            </div>
            <div className="divide-y divide-gray-100">
              {recapRows.map(({ sw, stats }) => {
                const firstOutcome = firstAttemptOutcome[sw.word_id];
                const historicalAvg = (sw.avg_success_rate_prod + sw.avg_success_rate_rec) / 2;
                const priorWasForgot = priorOutcomes[sw.word_id] === "forgot";
                const qualifiesForCelebration =
                  firstOutcome === "know" && (historicalAvg < 40 || priorWasForgot);
                return (
                <div key={sw.word_id} className="flex items-center px-5 py-3 hover:bg-gray-50 transition gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-gray-900 font-serif">{sw.words_dim.greek_text}</span>
                      <span className="text-gray-400">·</span>
                      <span className="text-gray-600 text-sm truncate">{sw.words_dim.french_text}</span>
                    </div>
                    {sw.words_dim.theme && (
                      <span className="text-xs text-gray-400">{sw.words_dim.theme}</span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0 text-xs font-semibold">
                    {qualifiesForCelebration && <span className="text-base" title="Hard-won win!">🎉</span>}
                    {stats.forgot > 0 && <span className="px-2 py-0.5 bg-red-100 text-red-600 rounded-full">✗ {stats.forgot}</span>}
                    {stats.meh > 0 && <span className="px-2 py-0.5 bg-yellow-100 text-yellow-600 rounded-full">? {stats.meh}</span>}
                    {stats.know > 0 && <span className="px-2 py-0.5 bg-green-100 text-green-600 rounded-full">✓ {stats.know}</span>}
                  </div>
                  <button
                    onClick={() => setEditingWord(sw.words_dim)}
                    className="p-1.5 text-gray-300 hover:text-blue-500 hover:bg-blue-50 rounded-full transition"
                    title="Edit word"
                    aria-label="Edit word"
                  >
                    <Edit2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                );
              })}
            </div>
          </div>
        </div>
      </main>
    );
  }

  if (queue.length === 0 && totalSessionSize === 0) {
    return (
      <main className="min-h-screen bg-gray-50 flex flex-col items-center justify-center p-6">
        <h2 className="text-2xl font-bold text-gray-800 mb-4">No words to practice!</h2>
        <p className="text-gray-500 mb-8">Add some vocabulary in the Vault first.</p>
        <button
          onClick={() => router.push("/vault")}
          className="px-6 py-3 bg-blue-600 text-white rounded-xl font-semibold shadow hover:bg-blue-700 transition"
        >
          Go to Vault
        </button>
      </main>
    );
  }

  const currentWord = queue[0];

  // Keep displayWordRef in sync with the current queue head whenever
  // the card is in the un-flipped (front) state, i.e. safe to swap content.
  // This prevents the front face from briefly painting the next card's data
  // while the flip-down animation is still in flight.
  if (!flipped) {
    displayWordRef.current = currentWord;
  }
  const displayWord = displayWordRef.current ?? currentWord;

  const isRec = displayWord.track === "rec";
  const promptText = isRec ? displayWord.words_dim.greek_text : displayWord.words_dim.french_text;
  const translationText = isRec ? displayWord.words_dim.french_text : displayWord.words_dim.greek_text;

  const currentRank = displayWord.words_dim.frequency_rank > 0 ? displayWord.words_dim.frequency_rank : 99999;
  const difficulty = getDifficultyFromRank(currentRank);
  const difficultyColors = {
    easy: "bg-green-100 text-green-700",
    medium: "bg-yellow-100 text-yellow-700",
    hard: "bg-orange-100 text-orange-700",
    niche: "bg-red-100 text-red-700"
  };
  const diffColor = difficultyColors[difficulty as keyof typeof difficultyColors] || "bg-gray-100 text-gray-700";

  const knownCount = masteredCount;
  const notSeenCount = queue.filter(w => !seenWordIds.has(w.word_id)).length;
  const mehCount = queue.filter(w => mehWordIds.has(w.word_id)).length;
  const forgotCount = queue.filter(w => seenWordIds.has(w.word_id) && !mehWordIds.has(w.word_id)).length;

  const progressPill = (
    <div className="flex items-center gap-3">
      <span className="flex items-center gap-1.5">
        <span className="text-sm">🟢</span>
        <span className="font-mono">{knownCount}</span>
      </span>
      <span className="flex items-center gap-1.5">
        <span className="text-sm">🟡</span>
        <span className="font-mono">{mehCount}</span>
      </span>
      <span className="flex items-center gap-1.5">
        <span className="text-sm">🔴</span>
        <span className="font-mono">{forgotCount}</span>
      </span>
      <span className="flex items-center gap-1.5">
        <span className="text-sm">⚫</span>
        <span className="font-mono">{notSeenCount}</span>
      </span>
    </div>
  );

  return (
    <main className="h-screen overflow-hidden md:overflow-visible md:min-h-screen md:h-auto flex flex-col md:items-center p-3 md:p-6">
      {/* Screen-reader live region — visually hidden, announces card flip and iteration changes */}
      <div aria-live="polite" aria-atomic="true" className="sr-only">{liveMessage}</div>
      {/* In-session Vault drawer — purely additive; never touches queue/attempts/timers */}
      <InSessionVaultDrawer
        isOpen={isVaultDrawerOpen}
        onClose={() => setIsVaultDrawerOpen(false)}
        userId={userId}
      />
      <EditWordModal
        isOpen={!!editingWord}
        onClose={() => setEditingWord(null)}
        word={editingWord}
        onSuccess={async () => {
          if (editingWord) {
            const { data, error } = await supabase.from('words_dim').select('*').eq('id', editingWord.id).single();
            if (error) console.error('[practice] refresh edited word failed', error);
            if (data) {
              // Null-safe guard: queue items whose words_dim is null are left
              // untouched rather than throwing on item.words_dim.id access.
              setQueue(prev => prev.map(item =>
                item.words_dim?.id === data.id ? { ...item, words_dim: data } : item
              ));
            }
          }
          setEditingWord(null);
        }}
      />
      {/* Mobile controls: stats pill + end button stacked */}
      <div className="md:hidden flex flex-col gap-2 w-full mb-3">
        <div className="w-full flex items-center justify-center gap-4 bg-white px-4 py-3 rounded-full border border-gray-200 shadow-sm font-semibold text-gray-700">
          <div className={`flex items-center gap-2 ${isLocked ? 'text-white' : ''}`}>
            <span className={isLocked ? 'text-white' : 'text-gray-400'}>⏱</span>
            <span className="w-12 text-center font-mono">{formatTime(elapsedSeconds)}</span>
          </div>
          <div className={`w-px h-4 ${isLocked ? 'bg-white' : 'bg-gray-300'}`} />
          {progressPill}
        </div>
        <div className="flex items-center justify-center gap-2">
          <button
            onClick={() => handleEndSession(false)}
            className="flex items-center bg-white border border-gray-200 shadow-sm rounded-full overflow-hidden transition hover:bg-red-50 font-medium text-sm"
          >
            <span className="px-4 py-2.5 text-gray-500 border-r border-gray-200">Review #{iteration}</span>
            <span className="flex items-center gap-2 px-4 py-2.5 text-red-500">
              <StopCircle className="w-4 h-4" />
              End practice
            </span>
          </button>
          <button
            onClick={() => setIsVaultDrawerOpen(true)}
            className="flex items-center gap-1.5 bg-white border border-gray-200 shadow-sm rounded-full px-4 py-2.5 font-medium text-sm text-gray-600 hover:bg-blue-50 hover:text-blue-600 transition"
            title="Open Vault"
          >
            <BookOpen className="w-4 h-4" />
            Vault
          </button>
        </div>
      </div>

      {/* Desktop controls: stats + end side by side, no back arrow */}
      <div className="hidden md:flex w-full max-w-2xl items-center justify-between gap-2 mb-8 mt-4">
        <div className="flex items-center gap-6 bg-white px-6 py-3 rounded-full border border-gray-200 shadow-sm font-semibold text-gray-700">
          <div className={`flex items-center gap-2 ${isLocked ? 'text-white' : ''}`}>
            <span className={isLocked ? 'text-white' : 'text-gray-400'}>⏱</span>
            <span className="w-12 text-center font-mono">{formatTime(elapsedSeconds)}</span>
          </div>
          <div className={`w-px h-4 ${isLocked ? 'bg-white' : 'bg-gray-300'}`} />
          {progressPill}
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setIsVaultDrawerOpen(true)}
            className="flex items-center gap-1.5 bg-white border border-gray-200 shadow-sm rounded-full px-4 py-2 font-medium text-sm text-gray-600 hover:bg-blue-50 hover:text-blue-600 transition"
            title="Open Vault"
          >
            <BookOpen className="w-4 h-4" />
            Vault
          </button>
          <button
            onClick={() => handleEndSession(false)}
            className="flex items-center bg-white border border-gray-200 shadow-sm rounded-full overflow-hidden transition hover:bg-red-50 font-medium text-sm"
          >
            <span className="px-4 py-2 text-gray-500 border-r border-gray-200">Review #{iteration}</span>
            <span className="flex items-center gap-1.5 px-4 py-2 text-red-500">
              <StopCircle className="w-4 h-4" />
              End Session
            </span>
          </button>
        </div>
      </div>

      {/* Card + action buttons: on mobile flex-col with 70/30 split */}
      <div className="flex-1 w-full md:max-w-2xl flex flex-col md:items-center md:justify-center md:-mt-12 min-h-0">
        {showIterationSplash ? (
          <div
            className="flex-[5] md:flex-none w-full md:aspect-[4/3] min-h-0 bg-white rounded-3xl shadow-lg border border-gray-100 flex flex-col items-center justify-center gap-4 cursor-pointer select-none"
            onClick={() => setShowIterationSplash(false)}
          >
            <span className="text-4xl">🔁</span>
            <p className="text-xl font-semibold text-gray-700">Review #{iteration} starting</p>
            <p className="text-sm text-gray-400">{queue.length} card{queue.length !== 1 ? "s" : ""} remaining — tap to continue</p>
          </div>
        ) : (
        <div
          className="flex-[5] md:flex-none w-full md:aspect-[4/3] perspective-1000 cursor-pointer min-h-0"
          onClick={() => { if (isLocked) return; setFlipped(!flipped); }}
        >
          <motion.div
            className="w-full h-full relative preserve-3d"
            animate={{ rotateY: flipped ? 180 : 0 }}
            transition={{ type: "spring", stiffness: 260, damping: 20 }}
          >
            {/* Front */}
            <div className="absolute w-full h-full backface-hidden bg-white rounded-3xl shadow-lg border border-gray-100 flex flex-col p-6 md:p-8 text-center">
              {/* Top chrome — flow layout: stacks on mobile, splits left/right on desktop */}
              <div className="flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
                <div className="flex flex-col items-start gap-2 order-2 md:order-1">
                  <span className="text-xs font-bold uppercase tracking-widest text-gray-400 bg-gray-100 px-3 py-1 rounded-full">
                    Theme: {displayWord.words_dim.theme || 'None'}
                  </span>
                  <span className={`text-[10px] font-bold uppercase tracking-widest px-2 py-0.5 rounded-full ${diffColor}`}>
                    {difficulty}
                  </span>
                </div>
                <div className="flex items-center gap-2 order-1 md:order-2 self-end md:self-auto">
                  <button
                    onClick={(e) => { e.stopPropagation(); navigator.clipboard.writeText(promptText); }}
                    className="p-2 text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded-full transition-colors z-10"
                    title="Copy word"
                    aria-label="Copy word"
                  >
                    <Copy className="w-4 h-4" />
                  </button>
                  <button
                    onClick={(e) => { e.stopPropagation(); window.open(`https://www.google.com/search?q=${encodeURIComponent(displayWord.words_dim.greek_text + ' meaning')}`, '_blank'); }}
                    className="p-2 text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded-full transition-colors z-10"
                    title="Search online"
                    aria-label="Search on Google"
                  >
                    <Search className="w-4 h-4" />
                  </button>
                  <button
                    onClick={(e) => { e.stopPropagation(); setEditingWord(displayWord.words_dim); }}
                    className="p-2 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-full transition-colors z-10"
                    title="Edit Word"
                    aria-label="Edit word"
                  >
                    <Edit2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="flex-1 flex flex-col items-center justify-center">
                <h2 className={`font-medium text-gray-900 mb-6 ${isRec ? 'text-5xl sm:text-6xl font-serif' : 'text-4xl sm:text-5xl'}`}>
                  {promptText}
                </h2>
                <p className="text-gray-400 font-medium">
                  {displayWord.words_dim.part_of_speech}
                </p>
              </div>

              <div className="text-gray-300 text-sm animate-pulse">
                Tap to flip
              </div>
            </div>

            {/* Back */}
            <div
              className="absolute w-full h-full backface-hidden bg-gray-900 rounded-3xl shadow-xl flex flex-col p-6 md:p-8 text-center"
              style={{ transform: "rotateY(180deg)" }}
            >
              <div className="flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
                <div className="flex flex-col items-start gap-2 order-2 md:order-1">
                  <span className="text-xs font-bold uppercase tracking-widest text-gray-400 bg-gray-800 px-3 py-1 rounded-full">
                    Theme: {displayWord.words_dim.theme || 'None'}
                  </span>
                  <span className={`text-[10px] font-bold uppercase tracking-widest px-2 py-0.5 rounded-full ${diffColor}`}>
                    {difficulty}
                  </span>
                </div>
                <div className="flex items-center gap-2 order-1 md:order-2 self-end md:self-auto">
                  <button
                    onClick={(e) => { e.stopPropagation(); navigator.clipboard.writeText(translationText); }}
                    className="p-2 text-gray-400 hover:text-white hover:bg-gray-700 rounded-full transition-colors z-10"
                    title="Copy word"
                    aria-label="Copy word"
                  >
                    <Copy className="w-4 h-4" />
                  </button>
                  <button
                    onClick={(e) => { e.stopPropagation(); window.open(`https://www.google.com/search?q=${encodeURIComponent(displayWord.words_dim.greek_text + ' meaning')}`, '_blank'); }}
                    className="p-2 text-gray-400 hover:text-white hover:bg-gray-700 rounded-full transition-colors z-10"
                    title="Search online"
                    aria-label="Search on Google"
                  >
                    <Search className="w-4 h-4" />
                  </button>
                  <button
                    onClick={(e) => { e.stopPropagation(); setEditingWord(displayWord.words_dim); }}
                    className="p-2 text-gray-400 hover:text-white hover:bg-gray-700 rounded-full transition-colors z-10"
                    title="Edit Word"
                    aria-label="Edit word"
                  >
                    <Edit2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="flex-1 flex flex-col items-center justify-center w-full pb-20">
                <p className="text-gray-400 text-lg mb-4">
                  {promptText}
                </p>
                <h2 className={`font-medium text-white ${!isRec ? 'text-5xl sm:text-6xl font-serif' : 'text-4xl sm:text-5xl'}`}>
                  {translationText}
                </h2>
              </div>
              
              {/* Interest Buttons */}
              <div className="absolute bottom-8 left-6 right-6 md:left-8 md:right-8 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-1">
                <button
                  onClick={(e) => handleInterest(e, "fav")}
                  disabled={isUpdatingInterest}
                  className={`p-2 md:p-3 rounded-full transition-colors ${currentInterestToggle === "fav" ? "bg-yellow-500/20 text-yellow-400" : "bg-gray-800 text-gray-400 hover:text-yellow-400 hover:bg-gray-700"}`}
                  title="Favorite"
                  aria-label="Mark as favourite"
                >
                  <Star className="w-5 h-5" fill={currentInterestToggle === "fav" ? "currentColor" : "none"} />
                </button>
                <div className="flex min-w-0 justify-center items-center gap-1">
                  <button
                    onClick={(e) => handleInterest(e, "down")}
                    disabled={isUpdatingInterest}
                    className={`min-w-0 px-2 md:px-4 py-2 rounded-full text-xs sm:text-sm font-bold leading-tight transition-colors ${isReviewingSkippedCard ? "bg-red-500/20 text-red-400" : "bg-gray-800 text-gray-400 hover:bg-gray-700"}`}
                    title="Review once and skip from remaining loops"
                    aria-label="Show this word less often"
                  >
                    Show less
                  </button>
                  <div
                    className="px-2 md:px-4 py-2 rounded-full text-xs sm:text-sm font-bold bg-gray-800 text-gray-400 flex items-center justify-center cursor-default"
                    title="Interest score (Heat)"
                  >
                    🔥 {Math.round(queue[0]?.interest_score || 0)}
                  </div>
                  <button
                    onClick={(e) => handleInterest(e, "up")}
                    disabled={isUpdatingInterest}
                    className={`min-w-0 px-2 md:px-4 py-2 rounded-full text-xs sm:text-sm font-bold leading-tight transition-colors ${currentInterestToggle === "up" ? "bg-green-500/20 text-green-400" : "bg-gray-800 text-gray-400 hover:bg-gray-700"}`}
                    aria-label="Show this word more often"
                  >
                    Show more
                  </button>
                </div>
                <div className="flex items-center justify-end gap-1">
                  <button
                    onClick={handleSkip}
                    disabled={isUpdatingInterest}
                    className="p-2 md:p-3 rounded-full transition-colors bg-gray-800 text-gray-400 hover:text-blue-400 hover:bg-gray-700"
                    title="Skip — defer to next pass"
                    aria-label="Skip word to next pass"
                  >
                    <SkipForward className="w-5 h-5" />
                  </button>
                  <button
                    onClick={(e) => handleInterest(e, "archive")}
                    disabled={isUpdatingInterest}
                    className={`p-2 md:p-3 rounded-full transition-colors ${currentInterestToggle === "archive" ? "bg-red-500/20 text-red-500" : "bg-gray-800 text-gray-400 hover:text-red-500 hover:bg-gray-700"}`}
                    title="Archive"
                    aria-label="Archive word"
                  >
                    <Archive className="w-5 h-5" />
                  </button>
                </div>
              </div>
            </div>
          </motion.div>
        </div>
        )}

        {/* Action Buttons */}
        <div className={`flex-[3] md:flex-none md:mt-12 flex items-center justify-center gap-4 transition-all duration-300 ${showIterationSplash || !flipped ? 'opacity-0 pointer-events-none' : isLocked ? 'opacity-40 pointer-events-none' : 'opacity-100'}`}>
          <button
            onClick={(e) => { e.stopPropagation(); handleAction("forgot"); }}
            disabled={isLocked || isUpdatingInterest}
            className="flex flex-col items-center justify-center w-24 h-24 rounded-full bg-red-100 text-red-600 hover:bg-red-200 transition shadow-sm"
          >
            <X className="w-8 h-8 mb-1" />
            <span className="text-xs font-bold uppercase tracking-wider">Forgot</span>
          </button>

          <button
            onClick={(e) => { e.stopPropagation(); handleAction("meh"); }}
            disabled={isLocked || isUpdatingInterest}
            className="flex flex-col items-center justify-center w-24 h-24 rounded-full bg-yellow-100 text-yellow-600 hover:bg-yellow-200 transition shadow-sm"
          >
            <HelpCircle className="w-8 h-8 mb-1" />
            <span className="text-xs font-bold uppercase tracking-wider">Unsure</span>
          </button>

          <button
            onClick={(e) => { e.stopPropagation(); handleAction("know"); }}
            disabled={isLocked || isUpdatingInterest}
            className="flex flex-col items-center justify-center w-24 h-24 rounded-full bg-green-100 text-green-600 hover:bg-green-200 transition shadow-sm"
          >
            <Check className="w-8 h-8 mb-1" />
            <span className="text-xs font-bold uppercase tracking-wider">Knew It</span>
          </button>
        </div>
      </div>
    </main>
  );
}

export default function PracticePage() {
  return (
    <Suspense fallback={
      <main className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="w-6 h-6 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
      </main>
    }>
      <PracticeSession />
    </Suspense>
  );
}
