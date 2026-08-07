import type { VersionApi } from "@/services/registry";
import { presentationApi } from "./presentation";

const canonicalVersionApi: VersionApi = {
  list(presentationId) {
    return presentationApi.listVersions(presentationId);
  },
  create(presentationId, input) {
    return presentationApi.createVersion(presentationId, input);
  },
  restore(presentationId, versionId) {
    return presentationApi.restoreVersion(presentationId, versionId);
  },
};

export const versionApi: VersionApi = canonicalVersionApi;
