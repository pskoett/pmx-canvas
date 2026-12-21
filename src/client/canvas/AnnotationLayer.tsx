import type { CanvasAnnotation } from '../types';
import { annotationPath } from '../../shared/annotation-stroke.js';
import { ANNOTATION_INKS } from '../theme/tokens';

export function annotationPaint(color: string) {
  return color === 'currentColor' ? 'var(--c-annotation)' : color;
}

export function InkPicker({ color, onChange }: { color: string; onChange: (ink: string) => void }) {
  return (
    <div class="annotation-inks" role="radiogroup" aria-label="Annotation ink">
      {Object.entries(ANNOTATION_INKS).map(([name, ink]) => (
        <label key={name}>
          <input
            type="radio"
            name="annotation-ink"
            aria-label={name}
            checked={color === ink}
            onChange={() => onChange(ink)}
          />
          <span aria-hidden="true" style={{ background: annotationPaint(ink) }}>
            {ink === 'currentColor' && 'A'}
          </span>
          <span aria-hidden="true" class="ink-name">
            {name}
          </span>
        </label>
      ))}
    </div>
  );
}

export function AnnotationLayer({ annotations }: { annotations: CanvasAnnotation[] }) {
  if (annotations.length === 0) return null;

  return (
    <svg class="annotation-layer" aria-hidden="true">
      {annotations.map((annotation) => {
        const color = annotationPaint(annotation.color);
        if (annotation.type === 'text') {
          const point = annotation.points[0];
          if (!point || !annotation.text) return null;
          return (
            <text
              key={annotation.id}
              x={point.x}
              y={point.y}
              fill={color}
              font-size={annotation.width}
              font-family="var(--font-ui)"
              font-weight="700"
              opacity="0.95"
            >
              {annotation.text}
            </text>
          );
        }
        return (
          <path
            key={annotation.id}
            data-annotation-id={annotation.id}
            d={annotationPath(annotation.points)}
            fill="none"
            stroke={color}
            stroke-width={annotation.width}
            stroke-linecap="round"
            stroke-linejoin="round"
            opacity="0.9"
          />
        );
      })}
    </svg>
  );
}
