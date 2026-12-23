import { useEffect, useRef } from 'react';

/**
 * Leaving for another page from outside the open sheet - a tapped push - by the sheet's own way out: it asks where
 * something was typed, and closes before the page goes. Without a sheet the way is free.
 */
type Leave = (go: () => void) => void;

const open: Leave[] = [];

export const leaveSheet: Leave = go => (open.at(-1) ?? (leave => leave()))(go);

/** Says how the sheet that is drawn is left for good. */
export const useLeftBy = (leave: Leave): void => {
  const latest = useRef(leave);
  useEffect(() => {
    latest.current = leave;
  });
  useEffect(() => {
    const by: Leave = go => latest.current(go);
    open.push(by);
    return () => void open.splice(open.indexOf(by), 1);
  }, []);
};
