/** What a 3D stage, or a picture made of one, was asked for that it cannot give, with what to do instead. */
export class Stage3DError extends Error {
    override readonly name = "Stage3DError";

    constructor(message: string, readonly code: string, readonly fix?: string) {
        super(message);
    }
}
