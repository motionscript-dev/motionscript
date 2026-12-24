/** Judging a 3D model against a reference: the camera a photo was taken from, a recorded scene drawn again to look at its shape, and how far two outlines agree. Pure data in and out; a host draws the scenes and reads the pictures. */

export { matchCamera, CameraMatchError } from "./camera-match";
export type { CameraMatch, CameraMatchErrorCode, CameraMatchOptions, CameraMatchPoint, CameraMatchPointResult } from "./camera-match";

export { backdropParts3D, partsBounds3D, partsOutline3D, reviewCameras3D, sceneParts3D, REVIEW_ANGLES_3D } from "./scene-parts";
export type { ModelInfo3D, ModelLookup3D, ReviewAngle3D, SceneLookups3D, ScenePart3D, SolidLookup3D } from "./scene-parts";

export { reviewScene3D, stageCamera3D, unshapedKinds3D } from "./review-scene";
export type { ReviewSceneOptions3D, SceneLook3D } from "./review-scene";

export { compareMasks, maskBox, maskFromOutline, maskFromPixels, outlineOf } from "./outline";
export type { MaskBox, MaskComparison, OutlineDifference, OutlinePictures, SubjectMask } from "./outline";
