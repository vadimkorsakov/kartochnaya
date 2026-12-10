export type BuildInfo = {
  version: string;
  sha: string;
  type: 'qa' | 'production';
  signature: string;
};

declare const __PLUGIN_BUILD_INFO__: BuildInfo;

export function pluginBuildInfo(dev: boolean): BuildInfo {
  return typeof __PLUGIN_BUILD_INFO__ === 'undefined'
    ? { version: '1.0.0', sha: 'local/unknown', type: dev ? 'qa' : 'production', signature: '0'.repeat(64) }
    : __PLUGIN_BUILD_INFO__;
}

export function sameBuild(main: BuildInfo, ui?: BuildInfo): boolean {
  return Boolean(ui && main.version === ui.version && main.sha === ui.sha &&
    main.type === ui.type && main.signature === ui.signature);
}
