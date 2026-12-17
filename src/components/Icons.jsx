import React from 'react';

export function BrandLogo({ size = 20 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="sqBg" x1="0" y1="0" x2="0" y2="64" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="70%" stopColor="#ECEEF3" />
          <stop offset="100%" stopColor="#D7DBE4" />
        </linearGradient>
        <linearGradient id="blueBar" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#1680FF" />
          <stop offset="100%" stopColor="#004BF5" />
        </linearGradient>
        <linearGradient id="redBar" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#FF1622" />
          <stop offset="100%" stopColor="#C90012" />
        </linearGradient>
      </defs>
      <rect x="4" y="4" width="56" height="56" rx="13" fill="url(#sqBg)" stroke="rgba(255,255,255,0.5)" strokeWidth="1" />
      {/* Left slanted electric blue pill */}
      <line x1="19" y1="42" x2="32.5" y2="21.5" stroke="url(#blueBar)" strokeWidth="8.2" strokeLinecap="round" />
      {/* Middle slanted red pill */}
      <line x1="31.5" y1="42" x2="45" y2="21.5" stroke="url(#redBar)" strokeWidth="8.2" strokeLinecap="round" />
      {/* Right vertical-angled red leg */}
      <path
        d="M41.5 42 V36.5 L48.5 26.2 V42 A3.5 3.5 0 0 1 41.5 42 Z"
        fill="url(#redBar)"
      />
    </svg>
  );
}

export function WindowsIcon({ size = 18 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="#38A5FF">
      <rect x="2" y="2" width="9.2" height="9.2" rx="1.2" />
      <rect x="12.8" y="2" width="9.2" height="9.2" rx="1.2" />
      <rect x="2" y="12.8" width="9.2" height="9.2" rx="1.2" />
      <rect x="12.8" y="12.8" width="9.2" height="9.2" rx="1.2" />
    </svg>
  );
}

export function UbuntuIcon({ size = 18 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="#FF7B47" strokeWidth="2">
      <circle cx="12" cy="12" r="7" />
      <circle cx="12" cy="3.5" r="1.6" fill="#FF7B47" />
      <circle cx="4.8" cy="16.2" r="1.6" fill="#FF7B47" />
      <circle cx="19.2" cy="16.2" r="1.6" fill="#FF7B47" />
    </svg>
  );
}

export function CheckCircleIcon({ size = 20, ok = true }) {
  return ok ? (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="10" fill="#30D158" />
      <path d="M7.5 12.5L10.5 15.5L16.5 9" stroke="#08160C" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ) : (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="10" fill="#FF9F0A" />
      <path d="M12 7.5V13" stroke="#1E1402" strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="12" cy="16.5" r="1.3" fill="#1E1402" />
    </svg>
  );
}

export function ChipIcon({ size = 20 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
      <rect x="6" y="6" width="12" height="12" rx="2" />
      <rect x="9.5" y="9.5" width="5" height="5" rx="0.8" />
      <path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4" strokeLinecap="round" />
    </svg>
  );
}

export function UsbIcon({ size = 16 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M12 3v14M12 3l-2.5 3h5L12 3zM7 10v3l5 2M17 9v4l-5 2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="12" cy="19.5" r="2" />
    </svg>
  );
}

export function FolderIcon({ size = 16 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
    </svg>
  );
}

export function CameraIcon({ size = 16 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M4 8a2 2 0 0 1 2-2h2l1.5-2h5L16 6h2a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8z" />
      <circle cx="12" cy="13" r="3.2" />
    </svg>
  );
}

export function DiscIcon({ size = 16 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="2.6" />
    </svg>
  );
}
