import * as buildInfo from 'build-info';

/** Only a package manager script sets npm_package_name, and the image starts node directly. */
export const APP_NAME = process.env.npm_package_name ?? 'ethereum-validators-monitoring';
export const APP_DESCRIPTION = process.env.npm_package_description;

export const USER_AGENT = `${APP_NAME}/${buildInfo.version}`;
