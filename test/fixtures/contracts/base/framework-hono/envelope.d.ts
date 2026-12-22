/** The three fields every JSON answer has, and the status that each kind of error gets. */
import type { ErrorKind } from "@middag-io/framework";
/** Says what status one error answers with, whatever its kind says. */
export declare function withStatus<E extends object>(error: E, status: number): E;
export declare function statusOf(error: {
    kind: ErrorKind | string;
}): number;
/** What went well. */
export declare function answered(data: unknown): {
    success: true;
    data: unknown;
    error: null;
};
/** What did not. `fields` is there only when there is something to say. */
export declare function refusedWith(error: {
    code: string;
    message: string;
    requestId: string;
    fields?: readonly string[];
}): {
    success: false;
    data: null;
    error: {
        code: string;
        message: string;
        requestId: string;
        fields?: readonly string[];
    };
};
//# sourceMappingURL=envelope.d.ts.map