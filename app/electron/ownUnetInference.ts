import { SPATIAL_UNET } from "./ownUnetWeights";
import type { OwnModel } from "./ownVoxelModel";

/**
 * TypeScript inference for the spatial 3D U-Net trained by trainer/train_unet.py.
 *
 * The model is small enough to run on the CPU in the Electron main process, which keeps the
 * generated model local and avoids shipping a Python runtime with the renderer. Tensor order is
 * fixed by trainer/export_unet.py; keep the two files in sync.
 */

const COLOUR_GRID = 16;
const CONDITION = 256;
const BASE = 64;

let decoded: { model: OwnModel; data: Float32Array; tensors: Tensors } | null = null;

type Tensors = ReturnType<typeof readTensors>;

function readTensors(flat: Float32Array, hasTextVolume: boolean, hasTextCoarse: boolean, grid: number) {
  let at = 0;
  const side = Math.floor(grid / 8);
  const coarse = Math.floor(grid / 4);
  const take = (count: number): Float32Array => {
    const value = flat.subarray(at, at + count);
    at += count;
    return value;
  };
  const tensors = {
    embedding: take(606 * 64),
    attentionW: take(64),
    attentionB: take(1),
    text1W: take(256 * 64),
    text1B: take(256),
    text2W: take(256 * 256),
    text2B: take(256),
    // v7 only: low-rank prompt -> 4³ spatial code. Old exports do not carry these values.
    textVolume0W: hasTextVolume ? take(32 * 256) : new Float32Array(0),
    textVolume0B: hasTextVolume ? take(32) : new Float32Array(0),
    textVolume2W: hasTextVolume ? take(64 * side ** 3 * 32) : new Float32Array(0),
    textVolume2B: hasTextVolume ? take(64 * side ** 3) : new Float32Array(0),
    textCoarse0W: hasTextCoarse ? take(256 * 256) : new Float32Array(0),
    textCoarse0B: hasTextCoarse ? take(256) : new Float32Array(0),
    textCoarse2W: hasTextCoarse ? take(coarse ** 3 * 256) : new Float32Array(0),
    textCoarse2B: hasTextCoarse ? take(coarse ** 3) : new Float32Array(0),
    image0W: take(32 * 3 * 9),
    image0B: take(32),
    image1W: take(32),
    image1B: take(32),
    image3W: take(64 * 32 * 9),
    image3B: take(64),
    image4W: take(64),
    image4B: take(64),
    image6W: take(128 * 64 * 9),
    image6B: take(128),
    image7W: take(128),
    image7B: take(128),
    imageProjectionW: take(256 * 128),
    imageProjectionB: take(256),
    imageSpatialW: take(64 * 128),
    imageSpatialB: take(64),
    imageSkip8W: take(32 * 64),
    imageSkip8B: take(32),
    imageSkip16W: take(16 * 32),
    imageSkip16B: take(16),
    imageSkip32W: take(16 * 3),
    imageSkip32B: take(16),
    conditionW: take(256 * 256),
    conditionB: take(256),
    constant: take(64 * side ** 3),
    block1: readBlock(take, 64),
    up1W: take(64 * 32 * 64),
    up1B: take(32),
    block2: readBlock(take, 32),
    up2W: take(32 * 16 * 64),
    up2B: take(16),
    block3: readBlock(take, 16),
    up3W: take(16 * 16 * 64),
    up3B: take(16),
    block4: readBlock(take, 16),
    occupancyW: take(16),
    occupancyB: take(1),
    colourW: take(3 * 16),
    colourB: take(3),
  };
  if (at !== flat.length) throw new Error(`Spatial model weights are ${at} values, file has ${flat.length}.`);
  return tensors;
}

function readBlock(take: (count: number) => Float32Array, channels: number) {
  return {
    norm1W: take(channels),
    norm1B: take(channels),
    conv1W: take(channels * channels * 27),
    conv1B: take(channels),
    norm2W: take(channels),
    norm2B: take(channels),
    conv2W: take(channels * channels * 27),
    conv2B: take(channels),
    filmW: take(channels * 2 * CONDITION),
    filmB: take(channels * 2),
  };
}

function tensorsFor(model: OwnModel): Tensors {
  if (decoded && decoded.model === model) return decoded.tensors;
  const binary = Buffer.from(model.weights, "base64");
  const copy = new ArrayBuffer(binary.byteLength - (binary.byteLength % 4));
  new Uint8Array(copy).set(binary.subarray(0, copy.byteLength));
  const flat = new Float32Array(copy);
  const tensors = readTensors(
    flat,
    model.textVolume === true,
    model.textCoarse === true,
    Number.isInteger(model.grid) && model.grid >= 32 ? model.grid : 32,
  );
  decoded = { model, data: flat, tensors };
  return tensors;
}

const silu = (value: number): number => value / (1 + Math.exp(-value));

function linear(input: Float32Array, weight: Float32Array, bias: Float32Array, outSize: number): Float32Array {
  const inSize = weight.length / outSize;
  const output = new Float32Array(outSize);
  for (let out = 0; out < outSize; out += 1) {
    let sum = bias[out];
    const row = out * inSize;
    for (let index = 0; index < inSize; index += 1) sum += input[index] * weight[row + index];
    output[out] = sum;
  }
  return output;
}

function groupNorm(
  input: Float32Array,
  channels: number,
  height: number,
  width: number,
  gamma: Float32Array,
  beta: Float32Array,
  groups = 8,
  depth = 1,
): Float32Array {
  const output = new Float32Array(input.length);
  const perGroup = channels / groups;
  const cells = height * width * depth;
  for (let group = 0; group < groups; group += 1) {
    let sum = 0;
    for (let channel = group * perGroup; channel < (group + 1) * perGroup; channel += 1) {
      const base = channel * cells;
      for (let i = 0; i < cells; i += 1) sum += input[base + i];
    }
    const mean = sum / (perGroup * cells);
    let variance = 0;
    for (let channel = group * perGroup; channel < (group + 1) * perGroup; channel += 1) {
      const base = channel * cells;
      for (let i = 0; i < cells; i += 1) {
        const delta = input[base + i] - mean;
        variance += delta * delta;
      }
    }
    const inverse = 1 / Math.sqrt(variance / (perGroup * cells) + 1e-5);
    for (let channel = group * perGroup; channel < (group + 1) * perGroup; channel += 1) {
      const base = channel * cells;
      for (let i = 0; i < cells; i += 1) output[base + i] = (input[base + i] - mean) * inverse * gamma[channel] + beta[channel];
    }
  }
  return output;
}

function conv2d(
  input: Float32Array,
  inChannels: number,
  height: number,
  width: number,
  weight: Float32Array,
  bias: Float32Array,
  outChannels: number,
  stride: number,
): { data: Float32Array; height: number; width: number } {
  const outHeight = Math.floor((height + 2 - 3) / stride) + 1;
  const outWidth = Math.floor((width + 2 - 3) / stride) + 1;
  const output = new Float32Array(outChannels * outHeight * outWidth);
  for (let oc = 0; oc < outChannels; oc += 1) {
    const outBase = oc * outHeight * outWidth;
    for (let oy = 0; oy < outHeight; oy += 1) {
      for (let ox = 0; ox < outWidth; ox += 1) {
        let sum = bias[oc];
        for (let ic = 0; ic < inChannels; ic += 1) {
          const inBase = ic * height * width;
          const kernelBase = (oc * inChannels + ic) * 9;
          for (let ky = 0; ky < 3; ky += 1) {
            const y = oy * stride + ky - 1;
            if (y < 0 || y >= height) continue;
            for (let kx = 0; kx < 3; kx += 1) {
              const x = ox * stride + kx - 1;
              if (x < 0 || x >= width) continue;
              sum += input[inBase + y * width + x] * weight[kernelBase + ky * 3 + kx];
            }
          }
        }
        output[outBase + oy * outWidth + ox] = sum;
      }
    }
  }
  return { data: output, height: outHeight, width: outWidth };
}

function conv3d(
  input: Float32Array,
  channels: number,
  size: number,
  weight: Float32Array,
  bias: Float32Array,
  outChannels: number,
): Float32Array {
  const output = new Float32Array(outChannels * size * size * size);
  const plane = size * size;
  for (let oc = 0; oc < outChannels; oc += 1) {
    const outBase = oc * plane * size;
    for (let z = 0; z < size; z += 1) {
      for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
          let sum = bias[oc];
          for (let ic = 0; ic < channels; ic += 1) {
            const inBase = ic * plane * size;
            const kernelBase = (oc * channels + ic) * 27;
            for (let kz = 0; kz < 3; kz += 1) {
              const zz = z + kz - 1;
              if (zz < 0 || zz >= size) continue;
              for (let ky = 0; ky < 3; ky += 1) {
                const yy = y + ky - 1;
                if (yy < 0 || yy >= size) continue;
                for (let kx = 0; kx < 3; kx += 1) {
                  const xx = x + kx - 1;
                  if (xx < 0 || xx >= size) continue;
                  sum += input[inBase + zz * plane + yy * size + xx] * weight[kernelBase + kz * 9 + ky * 3 + kx];
                }
              }
            }
          }
          output[outBase + z * plane + y * size + x] = sum;
        }
      }
    }
  }
  return output;
}

/** A 1x1 projection of a 2D feature map, used for the image skip connections. */
function project2d(
  input: Float32Array,
  inChannels: number,
  height: number,
  width: number,
  weight: Float32Array,
  bias: Float32Array,
  outChannels: number,
): Float32Array {
  const plane = height * width;
  const output = new Float32Array(outChannels * plane);
  for (let out = 0; out < outChannels; out += 1) {
    for (let cell = 0; cell < plane; cell += 1) {
      let sum = bias[out];
      for (let inputChannel = 0; inputChannel < inChannels; inputChannel += 1) {
        sum += input[inputChannel * plane + cell] * weight[out * inChannels + inputChannel];
      }
      output[out * plane + cell] = sum;
    }
  }
  return output;
}

/** Adds a 2D map, broadcast over depth, to a 3D feature volume. */
function addDepth(map: Float32Array, channels: number, size: number, volume: Float32Array): Float32Array {
  const plane = size * size;
  const output = Float32Array.from(volume);
  for (let channel = 0; channel < channels; channel += 1) {
    for (let z = 0; z < size; z += 1) {
      for (let cell = 0; cell < plane; cell += 1) output[channel * plane * size + z * plane + cell] += map[channel * plane + cell];
    }
  }
  return output;
}

function up3d(
  input: Float32Array,
  inChannels: number,
  size: number,
  weight: Float32Array,
  bias: Float32Array,
  outChannels: number,
): Float32Array {
  const outSize = size * 2;
  const output = new Float32Array(outChannels * outSize * outSize * outSize);
  const outPlane = outSize * outSize;
  for (let oc = 0; oc < outChannels; oc += 1) {
    const base = oc * outPlane * outSize;
    for (let i = 0; i < outPlane * outSize; i += 1) output[base + i] = bias[oc];
  }
  const inPlane = size * size;
  for (let ic = 0; ic < inChannels; ic += 1) {
    const inBase = ic * inPlane * size;
    for (let iz = 0; iz < size; iz += 1) {
      for (let iy = 0; iy < size; iy += 1) {
        for (let ix = 0; ix < size; ix += 1) {
          const value = input[inBase + iz * inPlane + iy * size + ix];
          if (value === 0) continue;
          for (let oc = 0; oc < outChannels; oc += 1) {
            const kernelBase = (ic * outChannels + oc) * 64;
            const outBase = oc * outPlane * outSize;
            for (let kz = 0; kz < 4; kz += 1) {
              const oz = iz * 2 - 1 + kz;
              if (oz < 0 || oz >= outSize) continue;
              for (let ky = 0; ky < 4; ky += 1) {
                const oy = iy * 2 - 1 + ky;
                if (oy < 0 || oy >= outSize) continue;
                for (let kx = 0; kx < 4; kx += 1) {
                  const ox = ix * 2 - 1 + kx;
                  if (ox < 0 || ox >= outSize) continue;
                  output[outBase + oz * outPlane + oy * outSize + ox] += value * weight[kernelBase + kz * 16 + ky * 4 + kx];
                }
              }
            }
          }
        }
      }
    }
  }
  return output;
}

function film(
  input: Float32Array,
  channels: number,
  size: number,
  condition: Float32Array,
  weight: Float32Array,
  bias: Float32Array,
  conv1W: Float32Array,
  conv1B: Float32Array,
  conv2W: Float32Array,
  conv2B: Float32Array,
  norm1W: Float32Array,
  norm1B: Float32Array,
  norm2W: Float32Array,
  norm2B: Float32Array,
): Float32Array {
  let h = groupNorm(input, channels, size, size, norm1W, norm1B, 8, size);
  for (let i = 0; i < h.length; i += 1) h[i] = silu(h[i]);
  h = conv3d(h, channels, size, conv1W, conv1B, channels);
  h = groupNorm(h, channels, size, size, norm2W, norm2B, 8, size);
  for (let i = 0; i < h.length; i += 1) h[i] = silu(h[i]);
  h = conv3d(h, channels, size, conv2W, conv2B, channels);
  // FiLM is a single Linear(condition -> channels * 2) applied to the condition vector.
  const scaleShift = linear(condition, weight, bias, channels * 2);
  const cells = size * size * size;
  const output = new Float32Array(input.length);
  for (let channel = 0; channel < channels; channel += 1) {
    const scale = scaleShift[channel];
    const shift = scaleShift[channels + channel];
    const base = channel * cells;
    for (let i = 0; i < cells; i += 1) output[base + i] = input[base + i] + h[base + i] * (1 + scale) + shift;
  }
  return output;
}

/** Runs the spatial model and returns [occupancy logits 32³, colour logits 16³ RGB]. */
export function spatialForward(model: OwnModel, tokens: ArrayLike<number>, imageInput?: ArrayLike<number>, applyCoarse?: boolean): Float32Array {
  const GRID = Number.isInteger(model.grid) && model.grid >= 32 ? model.grid : 32;
  const SIDE = Math.floor(GRID / 8);
  const COARSE = Math.floor(GRID / 4);
  const COLOUR_GRID = Number.isInteger(model.colourGrid) && model.colourGrid >= 2 ? model.colourGrid : 16;
  const t = tensorsFor(model);
  const pooled = new Float32Array(64);
  let total = 0;
  const scores: number[] = [];
  const valid: number[] = [];
  for (let tokenIndex = 0; tokenIndex < tokens.length; tokenIndex += 1) {
    const token = Number(tokens[tokenIndex]);
    if (token <= 0) continue;
    valid.push(token);
    let score = t.attentionB[0];
    const base = token * 64;
    for (let i = 0; i < 64; i += 1) score += t.embedding[base + i] * t.attentionW[i];
    scores.push(score);
  }
  if (valid.length) {
    const top = Math.max(...scores);
    let sum = 0;
    for (const score of scores) sum += Math.exp(score - top);
    total = sum;
    for (let index = 0; index < valid.length; index += 1) {
      const weight = Math.exp(scores[index] - top) / total;
      const base = valid[index] * 64;
      for (let i = 0; i < 64; i += 1) pooled[i] += t.embedding[base + i] * weight;
    }
  }
  let text = linear(pooled, t.text1W, t.text1B, 256);
  for (let i = 0; i < text.length; i += 1) text[i] = silu(text[i]);
  text = linear(text, t.text2W, t.text2B, 256);
  let textVolume: Float32Array | null = null;
  if (model.textVolume === true) {
    const seed = linear(text, t.textVolume0W, t.textVolume0B, 32);
    for (let i = 0; i < seed.length; i += 1) seed[i] = silu(seed[i]);
    textVolume = linear(seed, t.textVolume2W, t.textVolume2B, BASE * SIDE ** 3);
  }
  let textCoarse: Float32Array | null = null;
  if (model.textCoarse === true) {
    const coarseSeed = linear(text, t.textCoarse0W, t.textCoarse0B, 256);
    for (let i = 0; i < coarseSeed.length; i += 1) coarseSeed[i] = silu(coarseSeed[i]);
    textCoarse = linear(coarseSeed, t.textCoarse2W, t.textCoarse2B, COARSE ** 3);
  }

  const pixels = new Float32Array(3 * GRID * GRID);
  const hasReference = !!imageInput && (imageInput.length >= pixels.length || imageInput.length === GRID * GRID);
  const coarseAllowed = applyCoarse === undefined ? !hasReference : applyCoarse;
  if (imageInput && imageInput.length >= pixels.length) {
    for (let i = 0; i < pixels.length; i += 1) pixels[i] = Number(imageInput[i]);
  } else if (imageInput && imageInput.length === GRID * GRID) {
    for (let i = 0; i < GRID * GRID; i += 1) pixels[i] = Number(imageInput[i]);
  }
  let h = conv2d(pixels, 3, GRID, GRID, t.image0W, t.image0B, 32, 2);
  h = { data: groupNorm(h.data, 32, h.height, h.width, t.image1W, t.image1B), height: h.height, width: h.width };
  for (let i = 0; i < h.data.length; i += 1) h.data[i] = silu(h.data[i]);
  let h2 = conv2d(h.data, 32, h.height, h.width, t.image3W, t.image3B, 64, 2);
  h2 = { data: groupNorm(h2.data, 64, h2.height, h2.width, t.image4W, t.image4B), height: h2.height, width: h2.width };
  for (let i = 0; i < h2.data.length; i += 1) h2.data[i] = silu(h2.data[i]);
  let h3 = conv2d(h2.data, 64, h2.height, h2.width, t.image6W, t.image6B, 128, 2);
  h3 = { data: groupNorm(h3.data, 128, h3.height, h3.width, t.image7W, t.image7B), height: h3.height, width: h3.width };
  for (let i = 0; i < h3.data.length; i += 1) h3.data[i] = silu(h3.data[i]);
  const skip8 = project2d(h2.data, 64, h2.height, h2.width, t.imageSkip8W, t.imageSkip8B, 32);
  const skip16 = project2d(h.data, 32, h.height, h.width, t.imageSkip16W, t.imageSkip16B, 16);
  const skip32 = project2d(pixels, 3, GRID, GRID, t.imageSkip32W, t.imageSkip32B, 16);
  const image = new Float32Array(128);
  const plane = h3.height * h3.width;
  for (let channel = 0; channel < 128; channel += 1) {
    let sum = 0;
    for (let i = 0; i < plane; i += 1) sum += h3.data[channel * plane + i];
    image[channel] = sum / plane;
  }
  const projected = linear(image, t.imageProjectionW, t.imageProjectionB, 256);
  const condition = new Float32Array(256);
  const combined = new Float32Array(256);
  for (let i = 0; i < 256; i += 1) combined[i] = (text[i] ?? 0) + projected[i];
  const conditioned = linear(combined, t.conditionW, t.conditionB, 256);
  for (let i = 0; i < 256; i += 1) condition[i] = silu(conditioned[i]);

  const constant = new Float32Array(t.constant.length);
  constant.set(t.constant);
  const spatialPlane = SIDE * SIDE;
  for (let channel = 0; channel < 64; channel += 1) {
    for (let z = 0; z < SIDE; z += 1) {
      for (let cell = 0; cell < spatialPlane; cell += 1) {
        let sum = t.imageSpatialB[channel];
        for (let input = 0; input < 128; input += 1) sum += h3.data[input * spatialPlane + cell] * t.imageSpatialW[channel * 128 + input];
        const index = channel * SIDE ** 3 + z * spatialPlane + cell;
        constant[index] += sum;
        if (textVolume) constant[index] += textVolume[index];
      }
    }
  }
  let x = film(constant, 64, SIDE, condition, t.block1.filmW, t.block1.filmB, t.block1.conv1W, t.block1.conv1B, t.block1.conv2W, t.block1.conv2B, t.block1.norm1W, t.block1.norm1B, t.block1.norm2W, t.block1.norm2B);
  x = up3d(x, 64, SIDE, t.up1W, t.up1B, 32);
  x = addDepth(skip8, 32, GRID / 4, x);
  x = film(x, 32, GRID / 4, condition, t.block2.filmW, t.block2.filmB, t.block2.conv1W, t.block2.conv1B, t.block2.conv2W, t.block2.conv2B, t.block2.norm1W, t.block2.norm1B, t.block2.norm2W, t.block2.norm2B);
  x = up3d(x, 32, GRID / 4, t.up2W, t.up2B, 16);
  x = addDepth(skip16, 16, GRID / 2, x);
  x = film(x, 16, GRID / 2, condition, t.block3.filmW, t.block3.filmB, t.block3.conv1W, t.block3.conv1B, t.block3.conv2W, t.block3.conv2B, t.block3.norm1W, t.block3.norm1B, t.block3.norm2W, t.block3.norm2B);
  x = up3d(x, 16, GRID / 2, t.up3W, t.up3B, 16);
  x = addDepth(skip32, 16, GRID, x);
  x = film(x, 16, GRID, condition, t.block4.filmW, t.block4.filmB, t.block4.conv1W, t.block4.conv1B, t.block4.conv2W, t.block4.conv2B, t.block4.norm1W, t.block4.norm1B, t.block4.norm2W, t.block4.norm2B);

  const occupancy = new Float32Array(GRID ** 3);
  const cells = GRID ** 3;
  for (let i = 0; i < cells; i += 1) {
    let sum = t.occupancyB[0];
    for (let channel = 0; channel < 16; channel += 1) sum += x[channel * cells + i] * t.occupancyW[channel];
    if (textCoarse && coarseAllowed) {
      const factor = GRID / COARSE;
      const cx = Math.floor((i % GRID) / factor);
      const cy = Math.floor((Math.floor(i / GRID) % GRID) / factor);
      const cz = Math.floor(Math.floor(i / (GRID * GRID)) / factor);
      sum += 0.5 * textCoarse[cx + cy * COARSE + cz * COARSE * COARSE];
    }
    occupancy[i] = sum;
  }
  const colour = new Float32Array(COLOUR_GRID ** 3 * 3);
  const colourCells = COLOUR_GRID ** 3;
  const stride = GRID / COLOUR_GRID;
  for (let z = 0; z < COLOUR_GRID; z += 1) {
    for (let y = 0; y < COLOUR_GRID; y += 1) {
      for (let xCell = 0; xCell < COLOUR_GRID; xCell += 1) {
        const outIndex = xCell + y * COLOUR_GRID + z * COLOUR_GRID * COLOUR_GRID;
        for (let channel = 0; channel < 3; channel += 1) {
          let sum = t.colourB[channel];
          for (let feature = 0; feature < 16; feature += 1) {
            // Average-pool the 32³ feature volume down to the 16³ colour grid.
            let pooled = 0;
            for (let dz = 0; dz < stride; dz += 1) {
              for (let dy = 0; dy < stride; dy += 1) {
                for (let dx = 0; dx < stride; dx += 1) {
                  const index = (xCell * stride + dx) + (y * stride + dy) * GRID + (z * stride + dz) * GRID * GRID;
                  pooled += x[feature * cells + index];
                }
              }
            }
            sum += (pooled / (stride ** 3)) * t.colourW[channel * 16 + feature];
          }
          colour[outIndex * 3 + channel] = sum;
        }
      }
    }
  }
  const output = new Float32Array(occupancy.length + colour.length);
  output.set(occupancy, 0);
  output.set(colour, occupancy.length);
  return output;
}
