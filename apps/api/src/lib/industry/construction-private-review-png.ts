import {inflateSync} from 'node:zlib';

export const permitReviewedPngName='permit-reviewed-image.png';
export const permitReviewedPngMaxBytes=1024*1024;
const signature=Buffer.from('89504e470d0a1a0a','hex');
const cap=2048,maxPixels=2_097_152;
function crc32(bytes:Buffer){
  let crc=0xffffffff;
  for(const value of bytes){
    crc^=value;
    for(let j=0;j<8;j++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);
  }
  return (crc^0xffffffff)>>>0;
}
function invalid():never{throw new Error('Use a metadata-free noninterlaced PNG within the strict image size and pixel limits.');}
/** Verifies the disposable pilot's deliberately narrow raster subset. The original bytes are not transformed or previewed. */
export function validatePermitReviewedPng(bytes:Buffer){
  if(bytes.length<57||bytes.length>permitReviewedPngMaxBytes||!bytes.subarray(0,8).equals(signature))invalid();
  let offset=8,width=0,height=0,channels=0,ended=false,chunks=0;
  const data:Buffer[]=[];
  while(offset<bytes.length){
    if(++chunks>65||bytes.length-offset<12||ended)invalid();
    const len=bytes.readUInt32BE(offset),stop=offset+12+len;
    if(stop>bytes.length)invalid();
    const type=bytes.toString('ascii',offset+4,offset+8),body=bytes.subarray(offset+8,stop-4);
    if(crc32(bytes.subarray(offset+4,stop-4))!==bytes.readUInt32BE(stop-4))invalid();
    if(type==='IHDR'){
      if(offset!==8||len!==13)invalid();
      width=body.readUInt32BE(0);height=body.readUInt32BE(4);
      channels=body[9]===0?1:body[9]===2?3:body[9]===6?4:0;
      if(!width||!height||width>cap||height>cap||width*height>maxPixels||body[8]!==8||!channels||body[10]||body[11]||body[12])invalid();
    }else if(type==='IDAT'){
      if(!width||!len)invalid();
      data.push(body);
    }else if(type==='IEND'){
      if(!data.length||len||stop!==bytes.length)invalid();
      ended=true;
    }else invalid(); // no metadata, palette, animation, ICC, or other ancillary chunks
    offset=stop;
  }
  if(!ended)invalid();
  const compressed=Buffer.concat(data),stride=width*channels+1,predicted=stride*height;
  // Bound inflation to the exact scanline size and require the whole zlib stream to have been consumed.
  let decoded:Buffer;
  try{
    const result=inflateSync(compressed,{maxOutputLength:predicted,info:true}) as unknown as {buffer:Buffer;engine:{bytesWritten:number}};
    if(result.engine.bytesWritten!==compressed.length||result.buffer.length!==predicted)invalid();
    decoded=result.buffer;
  }catch{invalid();}
  for(let row=0;row<height;row++)if(decoded[row*stride]>4)invalid();
  return {width,height,length:bytes.length};
}
