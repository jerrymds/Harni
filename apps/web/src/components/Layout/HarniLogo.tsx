import React from 'react';

export interface HarniLogoProps {
  size?: number;
  className?: string;
  showText?: boolean;
  textClassName?: string;
}

/**
 * Harni Brand Logo
 * Obsidian rounded-square badge featuring a geometric terminal 'H'
 * with a cyan-to-violet gradient crossbar and subtle AI spark.
 * Kept visually aligned with apps/desktop/build/icon.svg.
 */
export const HarniLogo: React.FC<HarniLogoProps> = ({
  size = 32,
  className = '',
  showText = false,
  textClassName = '',
}) => {
  return (
    <div className={`inline-flex items-center gap-2.5 ${className}`}>
      <div
        className="relative flex items-center justify-center shrink-0 overflow-hidden select-none transition-transform duration-200 hover:scale-105"
        style={{ width: size, height: size }}
      >
        <svg
          width={size}
          height={size}
          viewBox="88 88 848 848"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          className="w-full h-full"
          aria-label="harni logo"
        >
          <defs>
            {/* 深炭藍黑基底漸層 */}
            <linearGradient id="harni-bg-grad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#1E293B" />
              <stop offset="100%" stopColor="#0F172A" />
            </linearGradient>

            {/* 內層柔和光暈 */}
            <radialGradient id="harni-ambient-glow" cx="72%" cy="24%" r="60%">
              <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.24" />
              <stop offset="55%" stopColor="#A78BFA" stopOpacity="0.10" />
              <stop offset="100%" stopColor="#0F172A" stopOpacity="0" />
            </radialGradient>

            {/* 主品牌漸層：曜藍天青 → 柔霧薰衣草紫 */}
            <linearGradient id="harni-accent-grad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#38BDF8" />
              <stop offset="100%" stopColor="#A78BFA" />
            </linearGradient>

            {/* 外框細微描邊漸層 */}
            <linearGradient id="harni-border-grad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#475569" stopOpacity="0.9" />
              <stop offset="100%" stopColor="#1E293B" stopOpacity="0.4" />
            </linearGradient>
          </defs>

          {/* 圓角方形底板 */}
          <rect x="88" y="88" width="848" height="848" rx="192" fill="url(#harni-bg-grad)" />
          <rect x="88" y="88" width="848" height="848" rx="192" fill="url(#harni-ambient-glow)" />
          <rect
            x="92"
            y="92"
            width="840"
            height="840"
            rx="188"
            fill="none"
            stroke="url(#harni-border-grad)"
            strokeWidth="8"
          />

          {/* 幾何 H 主體：左側柱（純白微冷灰） */}
          <rect x="272" y="256" width="112" height="512" rx="40" fill="#F8FAFC" />

          {/* 幾何 H 主體：右側柱（天青→薰衣草漸層） */}
          <rect x="640" y="256" width="112" height="512" rx="40" fill="url(#harni-accent-grad)" />

          {/* 中央橫槓（結合終端機 > 箭頭與連線意象） */}
          <path
            d="M348 456 H576 L628 512 L576 568 H348 Z"
            fill="url(#harni-accent-grad)"
            opacity="0.95"
          />
          {/* 左柱內側柔和接縫高光 */}
          <rect x="336" y="456" width="88" height="112" rx="16" fill="#F8FAFC" />

          {/* 終端機游標提示點（增強 Coding Agent 識別度） */}
          <rect x="448" y="492" width="112" height="40" rx="20" fill="#0F172A" opacity="0.88" />

          {/* 右上角極簡智能星芒 */}
          <path
            d="M780 206 L792 242 L828 254 L792 266 L780 302 L768 266 L732 254 L768 242 Z"
            fill="#38BDF8"
          />
        </svg>
      </div>

      {showText && (
        <span
          className={`font-bold tracking-tight text-ag-textPrimary select-none ${
            textClassName || 'text-base'
          }`}
        >
          harni
        </span>
      )}
    </div>
  );
};
