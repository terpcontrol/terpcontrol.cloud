/**
 * What may not be written of a grow's measurements, for the server that refuses it and the screen that says so first.
 *
 * A target runs from its lower end to its higher, and two measurements of one name cannot be told apart. Only what a
 * write brings is judged: the list is sent whole, so one stored before either was refused would otherwise hold back
 * every change beside it.
 *
 * It carries no schema, so a client imports it without pulling zod in.
 */
interface Measured {
    key: string;
    name: string;
    targetMin: number | null;
    targetMax: number | null;
}
/** Whether a measurement brings a target from its higher end down; `before` is it as it is stored. */
export declare const invertsTarget: ({ targetMin, targetMax }: Measured, before?: Measured) => boolean;
/** Whether a measurement brings a name another one of the list has; `before` is it as it is stored. */
export declare const takesName: ({ key, name }: Measured, list: readonly Measured[], before?: Measured) => boolean;
/** Why a list of measurements is refused over the one stored, and which of it is meant; null where it is taken. */
export declare const refusedMeasurement: <M extends Measured>(wanted: readonly M[], stored: readonly Measured[]) => {
    code: "measurement_target_inverted" | "measurement_name_taken";
    measurement: M;
} | null;
export {};
