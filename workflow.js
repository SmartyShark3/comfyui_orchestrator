/**
 * Modifies workflow JSON in place with prompt, seed, and input image.
 */
  export function prepareWorkflowJson(
    workflowJson,
    promptText,
    seed,
    imageName,
    negativePromptSuffix,
    extraInputImages = {},
    continuityOptions = {}
  ) {
    const workflow = JSON.parse(JSON.stringify(workflowJson)); // clone
    const { inputLatent = null, keystoneLatent = null, shotNumber = null, inputVideo = null } = continuityOptions || {};
    let foundInputImage = false;
    let foundInputVideo = false;
    let foundPrompt = false;
    let foundSeed = false;
    let foundNegativePrompt = false;
    let videoOutputNodeId = null;
    let imageOutputNodeId = null;
    let promptOutputNodeId = null;
    let latentOutputNodeId = null;
    let hasInputLatentNode = false;
    const unusedExtraImageNodeIds = new Set();

    for (const nodeId in workflow) {
      const node = workflow[nodeId];
      const title = node._meta?.title;

      if (title === 'APP_INPUT_IMAGE' || title === 'APP_INPUT_IMAGE_1') {
        if (node.inputs) {
          if ('image' in node.inputs) {
            node.inputs.image = imageName;
          } else if ('value' in node.inputs) {
            node.inputs.value = imageName;
          } else {
            node.inputs.image = imageName;
          }
          foundInputImage = true;
        }
      } else if (title === 'APP_INPUT_VIDEO') {
        if (node.inputs && typeof inputVideo === 'string' && inputVideo.trim()) {
          if ('file' in node.inputs) {
            node.inputs.file = inputVideo;
          } else if ('video' in node.inputs) {
            node.inputs.video = inputVideo;
          } else if ('value' in node.inputs) {
            node.inputs.value = inputVideo;
          } else {
            node.inputs.file = inputVideo;
          }
          foundInputVideo = true;
        }
      } else if (title && /^APP_INPUT_IMAGE_([2-9]|\d{2,})$/.test(title)) {
        const extraName = extraInputImages && typeof extraInputImages === 'object' ? extraInputImages[title] : null;
        if (typeof extraName === 'string' && extraName.trim()) {
          if (node.inputs) {
            if ('image' in node.inputs) {
              node.inputs.image = extraName;
            } else if ('value' in node.inputs) {
              node.inputs.value = extraName;
            } else {
              node.inputs.image = extraName;
            }
          }
        } else {
          unusedExtraImageNodeIds.add(nodeId);
        }
      } else if (title === 'APP_PROMPT') {
        if (node.inputs) {
          if ('text' in node.inputs) {
            node.inputs.text = promptText;
          } else if ('value' in node.inputs) {
            node.inputs.value = promptText;
          } else {
            node.inputs.text = promptText;
          }
          foundPrompt = true;
        }
      } else if (title === 'APP_SEED') {
        if (node.inputs) {
          if ('seed' in node.inputs) {
            node.inputs.seed = seed;
          } else if ('noise_seed' in node.inputs) {
            node.inputs.noise_seed = seed;
          } else if ('value' in node.inputs) {
            node.inputs.value = seed;
          } else {
            node.inputs.seed = seed;
          }
          foundSeed = true;
        }
      } else if (title === 'APP_NEGATIVE_PROMPT') {
        if (node.inputs) {
          foundNegativePrompt = true;
          if (negativePromptSuffix && typeof negativePromptSuffix === 'string') {
            const suffix = negativePromptSuffix.trim();
            if (suffix) {
              let currentText = '';
              let key = '';
              if ('text' in node.inputs) {
                currentText = node.inputs.text;
                key = 'text';
              } else if ('value' in node.inputs) {
                currentText = node.inputs.value;
                key = 'value';
              } else {
                currentText = '';
                key = 'text';
              }

              if (typeof currentText !== 'string') {
                currentText = '';
              }

              const separator = currentText
                ? (currentText.trim().endsWith(',') ? ' ' : ', ')
                : '';
              node.inputs[key] = currentText + separator + suffix;
            }
          }
        }
      } else if (title === 'APP_OUTPUT_VIDEO') {
        videoOutputNodeId = nodeId;
      } else if (title === 'APP_OUTPUT_IMAGE') {
        imageOutputNodeId = nodeId;
      } else if (title === 'APP_PROMPT_OUTPUT') {
        promptOutputNodeId = nodeId;
      } else if (title === 'APP_INPUT_LATENT') {
        hasInputLatentNode = true;
        if (node.inputs) {
          if (typeof inputLatent === 'string' && inputLatent.trim()) {
            if ('value' in node.inputs && !('latent_path' in node.inputs)) {
              node.inputs.value = inputLatent;
            } else {
              node.inputs.latent_path = inputLatent;
              node.inputs.clip_index = 1;
              node.inputs.folder = 'input';
            }
          } else {
            if ('value' in node.inputs && !('latent_path' in node.inputs)) {
              node.inputs.value = '';
            } else {
              node.inputs.latent_path = '';
              node.inputs.clip_index = 0;
              node.inputs.folder = 'input';
            }
          }
        }
      } else if (title === 'APP_KEYSTONE_LATENT') {
        if (node.inputs) {
          if (typeof keystoneLatent === 'string' && keystoneLatent.trim()) {
            if ('value' in node.inputs && !('latent_path' in node.inputs)) {
              node.inputs.value = keystoneLatent;
            } else {
              node.inputs.latent_path = keystoneLatent;
              node.inputs.clip_index = 1;
              node.inputs.folder = 'input';
            }
          } else {
            if ('value' in node.inputs && !('latent_path' in node.inputs)) {
              node.inputs.value = '';
            } else {
              node.inputs.latent_path = '';
              node.inputs.clip_index = 0;
              node.inputs.folder = 'input';
            }
          }
        }
      } else if (title === 'APP_SHOT_NUMBER') {
        if (node.inputs) {
          const effectiveShot = Number.isInteger(shotNumber) && shotNumber >= 1 ? shotNumber : (inputLatent ? 2 : 1);
          const key = 'value' in node.inputs ? 'value' : ('shot_number' in node.inputs ? 'shot_number' : 'value');
          node.inputs[key] = effectiveShot;
        }
      } else if (title === 'APP_OUTPUT_LATENT') {
        latentOutputNodeId = nodeId;
      }
    }

    if (hasInputLatentNode && typeof inputLatent === 'string' && inputLatent.trim()) {
      for (const node of Object.values(workflow)) {
        if (node?.class_type === 'MiniMaxH3ImageToVideo' && node.inputs && 'first_frame' in node.inputs) {
          delete node.inputs.first_frame;
        }
      }
    }

    if (unusedExtraImageNodeIds.size > 0) {
      for (const nodeId in workflow) {
        if (unusedExtraImageNodeIds.has(nodeId)) continue;
        const inputs = workflow[nodeId]?.inputs;
        if (!inputs) continue;
        for (const [key, val] of Object.entries(inputs)) {
          if (Array.isArray(val) && val.length >= 1 && unusedExtraImageNodeIds.has(String(val[0]))) {
            delete inputs[key];
          }
        }
      }
      for (const unusedId of unusedExtraImageNodeIds) {
        delete workflow[unusedId];
      }
    }

    return {
      workflow,
      foundInputImage,
      foundInputVideo,
      foundPrompt,
      foundSeed,
      foundNegativePrompt,
      videoOutputNodeId,
      imageOutputNodeId,
      promptOutputNodeId,
      latentOutputNodeId
    };
  }
