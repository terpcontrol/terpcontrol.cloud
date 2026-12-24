import { z } from 'zod';
/**
 * What a change does for a grower, as its pull request wrote it down in
 * `changelog/`. Notes are written for the person at the tent, not for a
 * developer, in English and translated into the app's other languages;
 * `internal` notes never leave the repository, so they have no type here.
 */
export declare const CHANGE_TYPES: readonly ["new", "changed", "fixed", "removed", "security"];
export declare const changeType: z.ZodEnum<{
    fixed: "fixed";
    changed: "changed";
    new: "new";
    removed: "removed";
    security: "security";
}>;
/** The words of a change note in one language: its text, and what has to be done once. */
export declare const changeNoteWords: z.ZodObject<{
    text: z.ZodString;
    action: z.ZodNullable<z.ZodString>;
}, z.core.$strip>;
export declare const changeNote: z.ZodObject<{
    id: z.ZodString;
    type: z.ZodEnum<{
        fixed: "fixed";
        changed: "changed";
        new: "new";
        removed: "removed";
        security: "security";
    }>;
    important: z.ZodBoolean;
    action: z.ZodNullable<z.ZodString>;
    text: z.ZodString;
    translations: z.ZodOptional<z.ZodNullable<z.ZodRecord<z.ZodString, z.ZodObject<{
        text: z.ZodString;
        action: z.ZodNullable<z.ZodString>;
    }, z.core.$strip>>>>;
    devices: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString>>>;
}, z.core.$strip>;
/** A build as a range of changes names it. */
export declare const firmwareRef: z.ZodObject<{
    id: z.ZodString;
    version: z.ZodString;
    createdAt: z.ZodISODateTime;
}, z.core.$strip>;
/**
 * What the changes of `GET /devices/{id}/firmwares/{firmwareId}/changes` are
 * counted from: the build the device runs (what installing it would change),
 * the class's last stable build made before it (what an update brought, every
 * test build in between combined), or nothing - the build's own notes.
 */
export declare const firmwareChangesQuery: z.ZodObject<{
    since: z.ZodDefault<z.ZodEnum<{
        running: "running";
        stable: "stable";
        own: "own";
    }>>;
    previous: z.ZodOptional<z.ZodString>;
}, z.core.$strip>;
/**
 * The answer: the notes between `from` and `to`. `newer` lists what comes with
 * `to`, `older` what going back to it takes away. `since` says what was counted
 * from - `previous` and `own` also where what was asked for was not there: a
 * class without an earlier stable build, a device whose running build the cloud
 * does not hold. `own` has no `from`, and its direction is `unknown`.
 */
export declare const firmwareChanges: z.ZodObject<{
    direction: z.ZodEnum<{
        unknown: "unknown";
        newer: "newer";
        older: "older";
        same: "same";
    }>;
    since: z.ZodEnum<{
        running: "running";
        stable: "stable";
        own: "own";
        previous: "previous";
    }>;
    from: z.ZodNullable<z.ZodObject<{
        id: z.ZodString;
        version: z.ZodString;
        createdAt: z.ZodISODateTime;
    }, z.core.$strip>>;
    to: z.ZodObject<{
        id: z.ZodString;
        version: z.ZodString;
        createdAt: z.ZodISODateTime;
    }, z.core.$strip>;
    notes: z.ZodArray<z.ZodObject<{
        id: z.ZodString;
        type: z.ZodEnum<{
            fixed: "fixed";
            changed: "changed";
            new: "new";
            removed: "removed";
            security: "security";
        }>;
        important: z.ZodBoolean;
        action: z.ZodNullable<z.ZodString>;
        text: z.ZodString;
        translations: z.ZodOptional<z.ZodNullable<z.ZodRecord<z.ZodString, z.ZodObject<{
            text: z.ZodString;
            action: z.ZodNullable<z.ZodString>;
        }, z.core.$strip>>>>;
        devices: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString>>>;
    }, z.core.$strip>>;
}, z.core.$strip>;
/** One release of the app on What's new: the notes one server start published. */
export declare const newsItem: z.ZodObject<{
    id: z.ZodString;
    at: z.ZodISODateTime;
    notes: z.ZodArray<z.ZodObject<{
        id: z.ZodString;
        type: z.ZodEnum<{
            fixed: "fixed";
            changed: "changed";
            new: "new";
            removed: "removed";
            security: "security";
        }>;
        important: z.ZodBoolean;
        action: z.ZodNullable<z.ZodString>;
        text: z.ZodString;
        translations: z.ZodOptional<z.ZodNullable<z.ZodRecord<z.ZodString, z.ZodObject<{
            text: z.ZodString;
            action: z.ZodNullable<z.ZodString>;
        }, z.core.$strip>>>>;
        devices: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString>>>;
    }, z.core.$strip>>;
}, z.core.$strip>;
export declare const news: z.ZodObject<{
    items: z.ZodArray<z.ZodObject<{
        id: z.ZodString;
        at: z.ZodISODateTime;
        notes: z.ZodArray<z.ZodObject<{
            id: z.ZodString;
            type: z.ZodEnum<{
                fixed: "fixed";
                changed: "changed";
                new: "new";
                removed: "removed";
                security: "security";
            }>;
            important: z.ZodBoolean;
            action: z.ZodNullable<z.ZodString>;
            text: z.ZodString;
            translations: z.ZodOptional<z.ZodNullable<z.ZodRecord<z.ZodString, z.ZodObject<{
                text: z.ZodString;
                action: z.ZodNullable<z.ZodString>;
            }, z.core.$strip>>>>;
            devices: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString>>>;
        }, z.core.$strip>>;
    }, z.core.$strip>>;
}, z.core.$strip>;
