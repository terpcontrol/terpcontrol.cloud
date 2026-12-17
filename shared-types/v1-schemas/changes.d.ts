import { z } from 'zod';
/**
 * What a change does for a grower, as its pull request wrote it down in
 * `changelog/`. Notes are English and written for the person at the tent, not
 * for a developer; `internal` notes never leave the repository, so they have no
 * type here.
 */
export declare const CHANGE_TYPES: readonly ["new", "changed", "fixed", "removed", "security"];
export declare const changeType: z.ZodEnum<{
    fixed: "fixed";
    changed: "changed";
    new: "new";
    removed: "removed";
    security: "security";
}>;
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
    devices: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString>>>;
}, z.core.$strip>;
/**
 * `GET /devices/{id}/firmwares/{firmwareId}/changes`: what moving the device
 * from the build it runs to this one changes. `newer` lists what comes with it,
 * `older` what going back takes away; `unknown` is a device whose running build
 * the cloud does not hold, and then only the chosen build's own notes are said.
 */
export declare const firmwareChanges: z.ZodObject<{
    direction: z.ZodEnum<{
        unknown: "unknown";
        newer: "newer";
        older: "older";
        same: "same";
    }>;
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
        devices: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString>>>;
    }, z.core.$strip>>;
}, z.core.$strip>;
/**
 * One item of What's new: a release of the app, or a firmware update one of the
 * reader's devices installed. Both carry the notes a grower reads; a firmware
 * item says which device and between which builds.
 */
export declare const newsItem: z.ZodObject<{
    id: z.ZodString;
    kind: z.ZodEnum<{
        app: "app";
        firmware: "firmware";
    }>;
    at: z.ZodISODateTime;
    deviceId: z.ZodNullable<z.ZodString>;
    fromVersion: z.ZodNullable<z.ZodString>;
    toVersion: z.ZodNullable<z.ZodString>;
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
        devices: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString>>>;
    }, z.core.$strip>>;
}, z.core.$strip>;
export declare const news: z.ZodObject<{
    items: z.ZodArray<z.ZodObject<{
        id: z.ZodString;
        kind: z.ZodEnum<{
            app: "app";
            firmware: "firmware";
        }>;
        at: z.ZodISODateTime;
        deviceId: z.ZodNullable<z.ZodString>;
        fromVersion: z.ZodNullable<z.ZodString>;
        toVersion: z.ZodNullable<z.ZodString>;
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
            devices: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString>>>;
        }, z.core.$strip>>;
    }, z.core.$strip>>;
}, z.core.$strip>;
