import { MediaDocument } from '@database/schemas/v1/media.schema';

/**
 * Whether a picture is this account's face: one uploaded as an avatar, by the account itself. Asked where an avatar is
 * named and again where it is served or exported, because what an account named before that was asked is still stored.
 */
export const isAvatarOf = (picture: Pick<MediaDocument, 'kind' | 'uploadedBy'> | null, userId: string): boolean =>
  picture !== null && picture.kind === 'avatar' && picture.uploadedBy === userId;
