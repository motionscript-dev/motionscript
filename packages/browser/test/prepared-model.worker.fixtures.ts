import { prepareModel3D } from "../src/model";

onmessage = (e: MessageEvent<Uint8Array>) => {
    prepareModel3D(e.data).then((saved) => postMessage(saved), (error) => postMessage(String(error)));
};
