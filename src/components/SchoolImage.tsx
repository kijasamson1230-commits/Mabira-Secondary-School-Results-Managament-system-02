import { useEffect, useState } from 'react';
import { BookOpen, GraduationCap } from 'lucide-react';

interface SchoolImageProps {
  src?: string | null;
  alt: string;
  className?: string;
  fallbackLabel?: string;
  variant?: 'crest' | 'photo';
}

export function SchoolImage({
  src,
  alt,
  className = '',
  fallbackLabel = 'Mabira Secondary School',
  variant = 'photo',
}: SchoolImageProps) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  const trimmedSrc = typeof src === 'string' ? src.trim() : '';

  if (!trimmedSrc || failed) {
    return (
      <div
        className={`flex flex-col items-center justify-center bg-gradient-to-br from-emerald-950 via-emerald-900 to-slate-900 text-emerald-50 ${className}`}
        role="img"
        aria-label={alt}
      >
        {variant === 'crest' ? (
          <GraduationCap className="h-7 w-7 text-amber-400" />
        ) : (
          <div className="flex flex-col items-center gap-2 p-4 text-center">
            <BookOpen className="h-8 w-8 text-amber-300/80" />
            <span className="text-xs font-medium tracking-wide text-emerald-100/80">{fallbackLabel}</span>
          </div>
        )}
      </div>
    );
  }

  return (
    <img
      src={trimmedSrc}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}
