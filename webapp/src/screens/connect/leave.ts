/**
 * Hands the browser to another site in place of this page, so Back does not
 * land on a question that has already been answered.
 */
export const leaveFor = (address: string): void => window.location.replace(address);
