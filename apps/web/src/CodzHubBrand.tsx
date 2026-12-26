import './CodzHubBrand.css';
import { useId } from 'react';
import { useTheme } from '@mui/material/styles';

const brandLabel = 'CodzHub WOO';

function BrandName() {
  return (
    <span className="codzhub-brand__text" dir="ltr">
      <strong className="codzhub-brand__name">
        Codz<span>Hub</span>
      </strong>
      <span className="codzhub-brand__edition">WOO</span>
    </span>
  );
}

export function CodzHubBrand({ compact = false }: { compact?: boolean }) {
  const { mode } = useTheme().palette;
  const asset = mode === 'dark' ? 'Dark' : 'Light';

  if (compact) {
    return (
      <img
        className="codzhub-brand codzhub-brand--compact"
        src="/brand/CodzHub_WOO_32.png"
        alt={brandLabel}
        width={36}
        height={36}
      />
    );
  }

  return (
    <span className="codzhub-brand" role="img" aria-label={brandLabel}>
      <img
        className="codzhub-brand__mark"
        src={'/brand/CodzHub_Code_Spark_Mark_' + asset + '.svg'}
        alt=""
        width={42}
        height={42}
      />
      <BrandName />
    </span>
  );
}

export function CodzHubBoot({ label }: { label: string }) {
  const spark = useId();

  return (
    <div className="codzhub-boot" role="status" aria-label={label}>
      <svg
        className="codzhub-boot__mark"
        viewBox="174 174 676 676"
        width={84}
        height={84}
        aria-hidden="true"
      >
        <defs>
          <linearGradient
            id={spark}
            x1="244"
            y1="258"
            x2="782"
            y2="762"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0" stopColor="#6d5bff" />
            <stop offset=".43" stopColor="#2f7bff" />
            <stop offset=".76" stopColor="#12d8ff" />
            <stop offset="1" stopColor="#49f2a8" />
          </linearGradient>
        </defs>
        <g fill="none" strokeLinecap="round" strokeLinejoin="round">
          <path
            pathLength="1"
            d="M418 326 L248 512 L418 698"
            stroke="currentColor"
            strokeWidth="82"
          />
          <path
            pathLength="1"
            d="M606 326 L776 512 L606 698"
            stroke="currentColor"
            strokeWidth="82"
          />
          <path
            pathLength="1"
            d="M570 316 L490 505 L548 505 L454 708"
            stroke={'url(#' + spark + ')'}
            strokeWidth="74"
          />
        </g>
      </svg>
      <span aria-hidden="true">
        <BrandName />
      </span>
    </div>
  );
}
