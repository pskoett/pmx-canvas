import { useLayoutEffect, useRef } from 'preact/hooks';

/** Keep floating canvas controls clear when their content wraps or is hidden. */
export function useChromeHeight(property: string, visible = true) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!visible) return;
    const element = ref.current;
    const shell = element?.closest<HTMLElement>('.app-shell');
    if (!element || !shell) return;
    const measure = () => shell.style.setProperty(property, `${element.getBoundingClientRect().height}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
      shell.style.removeProperty(property);
    };
  }, [property, visible]);
  return ref;
}
