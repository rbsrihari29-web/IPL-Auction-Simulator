import React from 'react';

export function Card({
  children,
  className = '',
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`rounded-xl border border-slate-800/90 bg-[#0d1424]/95 shadow-lg shadow-black/30 ${className}`}
    >
      {children}
    </div>
  );
}

export function Badge({
  children,
  tone = 'neutral',
  className = '',
}: {
  children: React.ReactNode;
  tone?: 'neutral' | 'amber' | 'emerald' | 'crimson' | 'sky';
  className?: string;
}) {
  const styles: Record<string, string> = {
    neutral: 'border-slate-700 bg-slate-800/80 text-slate-300',
    amber: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
    emerald: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
    crimson: 'border-red-500/40 bg-red-500/15 text-red-300',
    sky: 'border-sky-500/40 bg-sky-500/15 text-sky-300',
  };

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium tracking-wide ${styles[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function Button({
  children,
  variant = 'primary',
  size = 'md',
  className = '',
  disabled,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'danger' | 'success' | 'ghost';
  size?: 'sm' | 'md' | 'lg';
}) {
  const variants: Record<string, string> = {
    primary:
      'bg-amber-500 text-slate-950 hover:bg-amber-400 active:bg-amber-600 disabled:bg-amber-500/30 disabled:text-slate-400',
    secondary:
      'border border-slate-700 bg-slate-800/90 text-slate-100 hover:bg-slate-700/90 disabled:opacity-40',
    danger:
      'border border-red-500/40 bg-red-600/90 text-white hover:bg-red-500 disabled:opacity-40',
    success:
      'bg-emerald-500 text-slate-950 hover:bg-emerald-400 disabled:bg-emerald-500/30 disabled:text-slate-400',
    ghost: 'text-slate-300 hover:bg-slate-800/80 hover:text-white disabled:opacity-40',
  };

  const sizes: Record<string, string> = {
    sm: 'px-3 py-1.5 text-xs',
    md: 'px-4 py-2 text-sm',
    lg: 'px-5 py-3 text-base',
  };

  return (
    <button
      disabled={disabled}
      className={`inline-flex items-center justify-center gap-2 rounded-lg font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:cursor-not-allowed ${variants[variant]} ${sizes[size]} ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}

export function Input({
  className = '',
  ...props
}: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={`w-full rounded-lg border border-slate-700 bg-slate-900/90 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500 disabled:opacity-50 ${className}`}
      {...props}
    />
  );
}

export function Select({
  className = '',
  children,
  ...props
}: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={`w-full rounded-lg border border-slate-700 bg-slate-900/90 px-3 py-2 text-sm text-slate-100 focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500 disabled:opacity-50 ${className}`}
      {...props}
    >
      {children}
    </select>
  );
}
