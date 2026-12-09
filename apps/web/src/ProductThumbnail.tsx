import './ProductThumbnail.css';
import { useState } from 'react';
import ImageOutlined from '@mui/icons-material/ImageOutlined';

export function ProductThumbnail({ src }: { src?: string | null | undefined }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  return (
    <span className="product-thumbnail" aria-hidden="true">
      {src && src !== failedSrc ? (
        <img
          alt=""
          src={src}
          width={40}
          height={40}
          loading="lazy"
          fetchPriority="low"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailedSrc(src)}
        />
      ) : (
        <ImageOutlined fontSize="small" />
      )}
    </span>
  );
}
