// Shared client-side limits and bounded upload concurrency.
export const MAX_ATTACHMENTS=30;
export const MAX_ATTACHMENT_BYTES=512*1024*1024;
export const PROXY_UPLOAD_BYTES=90*1024*1024;
export const ATTACHMENT_ACCEPT=".pdf,.doc,.docx,.txt,.md,.csv,.xls,.xlsx,.ppt,.pptx,.zip,application/zip,image/*,audio/*,.ogg,.oga,.opus,application/ogg,video/*";
export const isArchive=(file:File)=>/\.zip$/i.test(file.name)||["application/zip","application/x-zip-compressed"].includes(file.type);
export async function mapAttachments<T>(files:File[],encode:(file:File)=>Promise<T>):Promise<T[]>{
 const result:T[]=[];
 // Sequential transfer prevents a batch of videos from saturating the connection
 // or using up the provider's three-minute signed URL before a PUT starts.
 for(const file of files)result.push(await encode(file));
 return result;
}
