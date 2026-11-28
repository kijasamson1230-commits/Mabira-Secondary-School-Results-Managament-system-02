import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react';
import type { FlyingImageItem, SchoolSettings } from '../shared/types.ts';
import { SchoolImage } from './SchoolImage.tsx';

interface FlyingImagesShowcaseProps {
  school: SchoolSettings;
  variant: 'login-inset' | 'overview-banner';
}

export function FlyingImagesShowcase({ school, variant }: FlyingImagesShowcaseProps) {
  const slides = useMemo<FlyingImageItem[]>(() => {
    const custom = Array.isArray(school.flying_images)
      ? school.flying_images.filter((item) => Boolean(item?.url))
      : [];
    if (custom.length > 0) return custom;

    const fallback: FlyingImageItem[] = [];
    if (school.study_image_url) {
      fallback.push({
        id: 'default-study',
        url: school.study_image_url,
        title: 'O-Level & A-Level Records',
        caption: 'Forms I–VI · TIE Curriculum & NECTA-style grading',
      });
    }
    if (school.hero_image_url) {
      fallback.push({
        id: 'default-hero',
        url: school.hero_image_url,
        title: school.school_name,
        caption: `${school.district} · ${school.region}`,
      });
    }
    return fallback;
  }, [school]);

  const intervalMs = useMemo(() => {
    const sec = Number(school.flying_image_interval_sec);
    const clamped = Number.isFinite(sec) && sec >= 2 && sec <= 120 ? sec : 5;
    return clamped * 1000;
  }, [school.flying_image_interval_sec]);

  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    setIndex((prev) => (slides.length > 0 ? prev % slides.length : 0));
  }, [slides.length]);

  useEffect(() => {
    if (!school.show_ambient_images || slides.length <= 1 || paused) return;
    const timer = window.setInterval(() => {
      setIndex((prev) => (prev + 1) % slides.length);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [school.show_ambient_images, slides.length, intervalMs, paused]);

  if (!school.show_ambient_images || slides.length === 0) return null;

  const active = slides[index % slides.length];

  if (variant === 'overview-banner') {
    return (
      <motion.div
        animate={{ y: [0, -3, 0] }}
        transition={{ duration: 7, repeat: Infinity, ease: 'easeInOut' }}
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        className="group relative hidden h-24 w-56 shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-slate-900 shadow-sm md:block"
      >
        <AnimatePresence mode="wait">
          <motion.div
            key={active.id}
            initial={{ opacity: 0, scale: 1.04 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.98 }}
            transition={{ duration: 0.55, ease: 'easeOut' }}
            className="h-full w-full"
          >
            <SchoolImage
              src={active.url}
              alt={active.title || school.school_name}
              className="h-full w-full object-cover"
            />
          </motion.div>
        </AnimatePresence>
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-slate-950/80 via-transparent to-transparent" />
        <div className="absolute bottom-1.5 left-2 right-2 flex items-center justify-between gap-2 text-[10px] text-white">
          <span className="truncate font-semibold">{active.title || school.school_name}</span>
          {slides.length > 1 && (
            <span className="font-mono-tabular shrink-0 rounded bg-black/50 px-1.5 py-0.5 text-[9px]">
              {(index % slides.length) + 1}/{slides.length}
            </span>
          )}
        </div>
        {slides.length > 1 && (
          <div className="absolute right-1.5 top-1.5 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
            <button
              type="button"
              onClick={() => setIndex((prev) => (prev - 1 + slides.length) % slides.length)}
              aria-label="Previous flying photo"
              className="rounded-full bg-black/55 p-0.5 text-white hover:bg-black/80"
            >
              <ChevronLeft className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => setIndex((prev) => (prev + 1) % slides.length)}
              aria-label="Next flying photo"
              className="rounded-full bg-black/55 p-0.5 text-white hover:bg-black/80"
            >
              <ChevronRight className="h-3 w-3" />
            </button>
          </div>
        )}
      </motion.div>
    );
  }

  return (
    <motion.div
      animate={{ y: [0, -8, 0] }}
      transition={{ duration: 6, repeat: Infinity, ease: 'easeInOut' }}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className="animate-float-gentle group absolute right-10 top-10 w-72 overflow-hidden rounded-xl border border-white/20 bg-slate-900/80 shadow-2xl backdrop-blur-md"
    >
      <div className="relative h-40 w-full overflow-hidden bg-slate-950">
        <AnimatePresence mode="wait">
          <motion.div
            key={active.id}
            initial={{ opacity: 0, x: 18, scale: 1.03 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={{ opacity: 0, x: -18, scale: 0.98 }}
            transition={{ duration: 0.55, ease: 'easeOut' }}
            className="h-full w-full"
          >
            <SchoolImage
              src={active.url}
              alt={active.title || 'Mabira Secondary School showcase'}
              className="h-full w-full object-cover"
            />
          </motion.div>
        </AnimatePresence>

        {slides.length > 1 && (
          <>
            <div className="absolute left-2.5 top-2.5 rounded-md bg-slate-950/65 px-2 py-0.5 font-mono-tabular text-[10px] font-semibold text-white backdrop-blur-sm">
              {(index % slides.length) + 1} / {slides.length}
            </div>
            <div className="absolute right-2 top-2 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
              <button
                type="button"
                onClick={() => setPaused((p) => !p)}
                aria-label={paused ? 'Resume slideshow' : 'Pause slideshow'}
                className="rounded-full bg-slate-950/70 p-1 text-white hover:bg-slate-950"
              >
                {paused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
              </button>
              <button
                type="button"
                onClick={() => setIndex((prev) => (prev - 1 + slides.length) % slides.length)}
                aria-label="Previous photo"
                className="rounded-full bg-slate-950/70 p-1 text-white hover:bg-slate-950"
              >
                <ChevronLeft className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => setIndex((prev) => (prev + 1) % slides.length)}
                aria-label="Next photo"
                className="rounded-full bg-slate-950/70 p-1 text-white hover:bg-slate-950"
              >
                <ChevronRight className="h-3 w-3" />
              </button>
            </div>
          </>
        )}
      </div>

      <div className="p-3 text-xs text-slate-100">
        <p className="truncate font-semibold">{active.title || 'O-Level & A-Level Records'}</p>
        <p className="mt-0.5 line-clamp-2 text-[11px] text-slate-300">
          {active.caption || 'Forms I–VI · TIE Curriculum & NECTA-style grading'}
        </p>

        {slides.length > 1 && (
          <div className="mt-2.5 flex items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1">
              {slides.map((s, i) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setIndex(i)}
                  aria-label={`View photo ${i + 1}`}
                  className={`h-1.5 rounded-full transition-all ${
                    i === index % slides.length ? 'w-4 bg-amber-400' : 'w-1.5 bg-white/35 hover:bg-white/60'
                  }`}
                />
              ))}
            </div>
            <span className="font-mono-tabular text-[10px] text-slate-400">
              {Math.round(intervalMs / 1000)}s
            </span>
          </div>
        )}
      </div>
    </motion.div>
  );
}
