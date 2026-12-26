// This fixed, reviewed identifier is the only runtime difference between
// distributions. No paths, remote endpoints or scripts are loaded from reports.
export const reportProject='Research'
if(!/^[A-Za-z][A-Za-z0-9-]{1,45}$/.test(reportProject))throw Error('Invalid local report identifier')
export const reportSchema=reportProject.toLowerCase()
export const sourceTag=new RegExp(String.raw`<meta\s+name=["']${reportSchema}-source-sha256["']\s+content=["']([a-f0-9]{64})["']\s*\/?>`,'ig')
