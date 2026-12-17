export interface DataStoredInToken {
  user_id: string;
  is_admin: boolean;
  stay_logged_in?: boolean;
  /** Session from the demo login: read-only access to what the demo account owns. */
  is_demo?: boolean;
  token_type: 'user' | 'refresh' | 'image' | 'download';
  /** On a `download` token: the one file it opens. */
  media_id?: string;
  secret: string;
  /**
   * The session the token was handed out with, which is the row the caller is
   * resolved against on every request. Empty on the install's own automation
   * token, which belongs to a script and has no session and no account.
   */
  session_id?: string;
  /** On a `download` token asked for with an API token: that token, which the download lives no longer than. */
  api_token_id?: string;
}
