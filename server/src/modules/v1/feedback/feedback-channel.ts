export interface FeedbackChannel {
  /** Where a report is posted. */
  url: string;
  /** `owner/name` of the repository it becomes an issue in. */
  repository: string;
}

const attribute = (tag: string, name: string): string | null => {
  const found = new RegExp(`\\s${name}\\s*=\\s*(?:'([^']*)'|"([^"]*)"|([^\\s>]+))`, 'i').exec(tag);
  return found ? (found[1] ?? found[2] ?? found[3]) : null;
};

/**
 * The feedback service of the markup this install puts on every page
 * (`CUSTOM_SCRIPT_TAG`), or null where that loads no BugDrop. Read from there
 * rather than from a setting of its own, so that what is reported here and in
 * the app's own form always ends up in the same place, and neither exists
 * without the other. The address is worked out as the widget does it.
 */
export const feedbackChannelOf = (markup: string): FeedbackChannel | null => {
  for (const [tag] of markup.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<script\b[^>]*>/gi)) {
    const repository = attribute(tag, 'data-repo');
    const src = attribute(tag, 'src');
    if (!repository || !src || !/^[\w.-]+\/[\w.-]+$/.test(repository)) continue;
    const api = attribute(tag, 'data-api-url') || src.replace(/\/widget(?:\.v[\d.]+)?\.js$/, '/api');
    if (api !== src && /^https?:\/\//.test(api)) return { url: `${api}/feedback`, repository };
  }
  return null;
};
