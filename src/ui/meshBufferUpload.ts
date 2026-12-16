import { BufferAttribute, type BufferGeometry } from 'three';

const CHUNK_BYTES = 256 * 1024;
const task = (signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  signal.throwIfAborted();
  const cancel = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { signal.removeEventListener('abort', cancel); resolve(); }, 0);
  signal.addEventListener('abort', cancel, { once: true });
});

/** Keep CPU accessors for raycasting while supplying an explicitly uploaded GPU buffer. */
export async function uploadMeshBuffers(gl: WebGLRenderingContext | WebGL2RenderingContext, geometries: readonly BufferGeometry[], signal: AbortSignal) {
  const uploaded: { attribute: BufferAttribute; buffer: WebGLBuffer }[] = [];
  let disposed = false;
  const seen = new Set<BufferAttribute>();
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (const { buffer } of uploaded) gl.deleteBuffer(buffer);
  };
  try {
    for (const geometry of geometries) {
      const attributes = [...Object.values(geometry.attributes), ...(geometry.index ? [geometry.index] : [])];
      for (const attribute of attributes) {
        if (!(attribute instanceof BufferAttribute)) continue;
        if (seen.has(attribute)) continue;
        seen.add(attribute);
        const array = attribute.array;
        if (!(array instanceof Float32Array || array instanceof Uint32Array) || array.byteLength < CHUNK_BYTES) continue;
        signal.throwIfAborted();
        const buffer = gl.createBuffer();
        if (!buffer) throw new Error('Unable to allocate mesh display buffer');
        uploaded.push({ attribute, buffer });
        const target = attribute === geometry.index ? gl.ELEMENT_ARRAY_BUFFER : gl.ARRAY_BUFFER;
        if ('bindVertexArray' in gl) gl.bindVertexArray(null);
        gl.bindBuffer(target, buffer);
        gl.bufferData(target, array.byteLength, gl.STATIC_DRAW);
        await task(signal);
        let sliceStarted = performance.now();
        for (let offset = 0; offset < array.byteLength; offset += CHUNK_BYTES) {
          signal.throwIfAborted();
          if (performance.now() - sliceStarted >= 8) {
            await task(signal);
            sliceStarted = performance.now();
          }
          if ('bindVertexArray' in gl) gl.bindVertexArray(null);
          gl.bindBuffer(target, buffer);
          gl.bufferSubData(target, offset, new Uint8Array(array.buffer, array.byteOffset + offset, Math.min(CHUNK_BYTES, array.byteLength - offset)));
        }
        Object.assign(attribute, { isGLBufferAttribute: true, buffer, type: array instanceof Float32Array ? gl.FLOAT : gl.UNSIGNED_INT, elementSize: array.BYTES_PER_ELEMENT });
      }
    }
    signal.throwIfAborted();
    return dispose;
  } catch (error) {
    for (const { attribute } of uploaded) {
      for (const key of ['isGLBufferAttribute', 'buffer', 'type', 'elementSize']) Reflect.deleteProperty(attribute, key);
    }
    dispose();
    throw error;
  } finally {
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }
}
