import { describe, it, expect } from 'vitest';
import { prepareWorkflowJson } from '../workflow.js';

describe('Workflow JSON preparation', () => {
  it('should propagate prompt and seed to primitive node value keys', () => {
    const mockWorkflow = {
      "10": {
        "inputs": {
          "image": "old_image.png"
        },
        "_meta": { "title": "APP_INPUT_IMAGE" }
      },
      "20": {
        "inputs": {
          "value": "Old default prompt text"
        },
        "class_type": "PrimitiveStringMultiline",
        "_meta": { "title": "APP_PROMPT" }
      },
      "30": {
        "inputs": {
          "value": 123456
        },
        "class_type": "PrimitiveInt",
        "_meta": { "title": "APP_SEED" }
      },
      "40": {
        "inputs": {},
        "_meta": { "title": "APP_OUTPUT_VIDEO" }
      }
    };

    const newPrompt = "A beautiful sunny day in the park";
    const newSeed = 987654321;
    const newImage = "generated_input_frame_99.png";

    const { workflow, foundInputImage, foundPrompt, foundSeed, videoOutputNodeId } = prepareWorkflowJson(
      mockWorkflow,
      newPrompt,
      newSeed,
      newImage
    );

    expect(foundInputImage).toBe(true);
    expect(foundPrompt).toBe(true);
    expect(foundSeed).toBe(true);
    expect(videoOutputNodeId).toBe("40");

    // Check mutated values
    expect(workflow["10"].inputs.image).toBe(newImage);
    expect(workflow["20"].inputs.value).toBe(newPrompt);
    expect(workflow["30"].inputs.value).toBe(newSeed);
  });

  it('should propagate parameters to standard keys as fallbacks', () => {
    const mockWorkflow = {
      "10": {
        "inputs": {
          "image": "old_image.png"
        },
        "_meta": { "title": "APP_INPUT_IMAGE" }
      },
      "20": {
        "inputs": {
          "text": "Old default prompt text"
        },
        "_meta": { "title": "APP_PROMPT" }
      },
      "30": {
        "inputs": {
          "noise_seed": 100
        },
        "_meta": { "title": "APP_SEED" }
      },
      "40": {
        "inputs": {},
        "_meta": { "title": "APP_OUTPUT_VIDEO" }
      }
    };

    const newPrompt = "A futuristic city skyline";
    const newSeed = 7777777;
    const newImage = "init_image.png";

    const { workflow } = prepareWorkflowJson(mockWorkflow, newPrompt, newSeed, newImage);

    expect(workflow["10"].inputs.image).toBe(newImage);
    expect(workflow["20"].inputs.text).toBe(newPrompt);
    expect(workflow["30"].inputs.noise_seed).toBe(newSeed);
  });

  it('should return promptOutputNodeId if APP_PROMPT_OUTPUT node is present', () => {
    const mockWorkflow = {
      "10": {
        "inputs": {},
        "_meta": { "title": "APP_PROMPT_OUTPUT" }
      },
      "20": {
        "inputs": {},
        "_meta": { "title": "APP_OUTPUT_VIDEO" }
      }
    };

    const { promptOutputNodeId, videoOutputNodeId } = prepareWorkflowJson(mockWorkflow, "", 0, "");
    expect(promptOutputNodeId).toBe("10");
    expect(videoOutputNodeId).toBe("20");
  });

  it('should return promptOutputNodeId as null if APP_PROMPT_OUTPUT node is absent', () => {
    const mockWorkflow = {
      "20": {
        "inputs": {},
        "_meta": { "title": "APP_OUTPUT_VIDEO" }
      }
    };

    const { promptOutputNodeId, videoOutputNodeId } = prepareWorkflowJson(mockWorkflow, "", 0, "");
    expect(promptOutputNodeId).toBeNull();
    expect(videoOutputNodeId).toBe("20");
  });

  it('should return imageOutputNodeId if APP_OUTPUT_IMAGE node is present', () => {
    const mockWorkflow = {
      "30": {
        "inputs": {},
        "_meta": { "title": "APP_OUTPUT_IMAGE" }
      }
    };

    const { imageOutputNodeId, videoOutputNodeId } = prepareWorkflowJson(mockWorkflow, "", 0, "");
    expect(imageOutputNodeId).toBe("30");
    expect(videoOutputNodeId).toBeNull();
  });

  it('should append negative prompt suffix to APP_NEGATIVE_PROMPT node using text or value keys', () => {
    const mockWorkflow = {
      "10": {
        "inputs": {
          "text": "original_neg"
        },
        "_meta": { "title": "APP_NEGATIVE_PROMPT" }
      },
      "20": {
        "inputs": {
          "value": "original_neg_val"
        },
        "_meta": { "title": "APP_NEGATIVE_PROMPT" }
      }
    };

    const { workflow, foundNegativePrompt } = prepareWorkflowJson(mockWorkflow, "", 0, "", "suffix_neg");
    expect(foundNegativePrompt).toBe(true);
    expect(workflow["10"].inputs.text).toBe("original_neg, suffix_neg");
    expect(workflow["20"].inputs.value).toBe("original_neg_val, suffix_neg");
  });

  it('should handle comma separation correctly when appending negative prompts', () => {
    const mockWorkflow = {
      "10": {
        "inputs": {
          "text": "original_neg,"
        },
        "_meta": { "title": "APP_NEGATIVE_PROMPT" }
      },
      "20": {
        "inputs": {
          "text": ""
        },
        "_meta": { "title": "APP_NEGATIVE_PROMPT" }
      }
    };

    const { workflow } = prepareWorkflowJson(mockWorkflow, "", 0, "", "suffix_neg");
    expect(workflow["10"].inputs.text).toBe("original_neg, suffix_neg");
    expect(workflow["20"].inputs.text).toBe("suffix_neg");
  });

  it('should handle nodes with no inputs object without throwing', () => {
    const mockWorkflow = {
      "10": {
        "_meta": { "title": "APP_PROMPT" }
      },
      "20": {
        "_meta": { "title": "APP_NEGATIVE_PROMPT" }
      }
    };

    expect(() => prepareWorkflowJson(mockWorkflow, "prompt", 123, "img.png", "suffix")).not.toThrow();
  });

  it('should not mutate the original workflow object', () => {
    const mockWorkflow = {
      "10": {
        "inputs": { "text": "original" },
        "_meta": { "title": "APP_PROMPT" }
      }
    };

    const originalJsonStr = JSON.stringify(mockWorkflow);
    prepareWorkflowJson(mockWorkflow, "new prompt", 123, "img.png");
    expect(JSON.stringify(mockWorkflow)).toBe(originalJsonStr);
  });

  it('should handle non-string currentText gracefully when appending negative prompt', () => {
    const mockWorkflow = {
      "10": {
        "inputs": {
          "text": 12345
        },
        "_meta": { "title": "APP_NEGATIVE_PROMPT" }
      }
    };

    const { workflow } = prepareWorkflowJson(mockWorkflow, "", 0, "", "suffix_neg");
    expect(workflow["10"].inputs.text).toBe("suffix_neg");
  });

  it('should treat empty or whitespace-only negative prompt suffix as no-op', () => {
    const mockWorkflow = {
      "10": {
        "inputs": {
          "text": "original_neg"
        },
        "_meta": { "title": "APP_NEGATIVE_PROMPT" }
      }
    };

    const { workflow: wf1 } = prepareWorkflowJson(mockWorkflow, "", 0, "", "");
    expect(wf1["10"].inputs.text).toBe("original_neg");

    const { workflow: wf2 } = prepareWorkflowJson(mockWorkflow, "", 0, "", "   ");
    expect(wf2["10"].inputs.text).toBe("original_neg");
  });

  it('should create text key fallback when node has inputs but neither text nor value', () => {
    const mockWorkflow = {
      "10": {
        "inputs": {},
        "_meta": { "title": "APP_NEGATIVE_PROMPT" }
      }
    };

    const { workflow } = prepareWorkflowJson(mockWorkflow, "", 0, "", "suffix_neg");
    expect(workflow["10"].inputs.text).toBe("suffix_neg");
  });

  it('should treat APP_INPUT_IMAGE_1 as primary input and prune unused APP_INPUT_IMAGE_2..N nodes and their downstream links', () => {
    const mockWorkflow = {
      "1": { "inputs": { "image": "placeholder.png" }, "_meta": { "title": "APP_INPUT_IMAGE_1" } },
      "2": { "inputs": { "image": "example.png" }, "_meta": { "title": "APP_INPUT_IMAGE_2" } },
      "3": { "inputs": { "image": "example.png" }, "_meta": { "title": "APP_INPUT_IMAGE_3" } },
      "4": {
        "inputs": {
          "ref_images.ref_image_0": ["1", 0],
          "ref_images.ref_image_1": ["2", 0],
          "ref_images.ref_image_2": ["3", 0]
        },
        "_meta": { "title": "MiniMax H3 Reference to Video" }
      }
    };

    const { workflow, foundInputImage } = prepareWorkflowJson(mockWorkflow, "p", 1, "main.png", "");
    expect(foundInputImage).toBe(true);
    expect(workflow["1"].inputs.image).toBe("main.png");
    expect(workflow["2"]).toBeUndefined();
    expect(workflow["3"]).toBeUndefined();
    expect(workflow["4"].inputs["ref_images.ref_image_0"]).toEqual(["1", 0]);
    expect(workflow["4"].inputs["ref_images.ref_image_1"]).toBeUndefined();
    expect(workflow["4"].inputs["ref_images.ref_image_2"]).toBeUndefined();
    expect(mockWorkflow["2"]).toBeDefined();
  });

  it('should populate provided APP_INPUT_IMAGE_2..N nodes while pruning omitted ones', () => {
    const mockWorkflow = {
      "1": { "inputs": { "image": "placeholder.png" }, "_meta": { "title": "APP_INPUT_IMAGE_1" } },
      "2": { "inputs": { "image": "example.png" }, "_meta": { "title": "APP_INPUT_IMAGE_2" } },
      "3": { "inputs": { "image": "example.png" }, "_meta": { "title": "APP_INPUT_IMAGE_3" } },
      "4": {
        "inputs": {
          "ref_images.ref_image_0": ["1", 0],
          "ref_images.ref_image_1": ["2", 0],
          "ref_images.ref_image_2": ["3", 0]
        },
        "_meta": { "title": "MiniMax H3 Reference to Video" }
      }
    };

    const { workflow } = prepareWorkflowJson(mockWorkflow, "p", 1, "main.png", "", {
      APP_INPUT_IMAGE_2: "ref2.png"
    });
    expect(workflow["1"].inputs.image).toBe("main.png");
    expect(workflow["2"].inputs.image).toBe("ref2.png");
    expect(workflow["3"]).toBeUndefined();
    expect(workflow["4"].inputs["ref_images.ref_image_1"]).toEqual(["2", 0]);
    expect(workflow["4"].inputs["ref_images.ref_image_2"]).toBeUndefined();
  });

  it('populates continuity latent nodes, shot number, and strips MiniMaxH3ImageToVideo.first_frame on Round 2+', () => {
    const baseWorkflow = {
      "1": { "inputs": { "image": "old.png" }, "class_type": "LoadAndResizeImage", "_meta": { "title": "APP_INPUT_IMAGE" } },
      "2": { "inputs": { "value": 1 }, "class_type": "PrimitiveInt", "_meta": { "title": "APP_SHOT_NUMBER" } },
      "3": { "inputs": { "latent_path": "old.safetensors", "clip_index": 5, "folder": "output" }, "class_type": "GeiruLoadLatent", "_meta": { "title": "APP_INPUT_LATENT" } },
      "4": { "inputs": { "latent_path": "oldk.safetensors", "clip_index": 5, "folder": "output" }, "class_type": "GeiruLoadLatent", "_meta": { "title": "APP_KEYSTONE_LATENT" } },
      "5": { "inputs": { "width": ["1", 2], "height": ["1", 3], "first_frame": ["1", 0] }, "class_type": "MiniMaxH3ImageToVideo" },
      "6": { "inputs": { "width": ["10", 1], "height": ["11", 1], "first_frame": ["1", 0] }, "class_type": "MiniMaxH3ImageToVideo" },
      "7": { "inputs": {}, "class_type": "GeiruSaveLatent", "_meta": { "title": "APP_OUTPUT_LATENT" } },
      "8": { "inputs": {}, "class_type": "SaveVideo", "_meta": { "title": "APP_OUTPUT_VIDEO" } }
    };

    // Round 1: no inputLatent -> clip_index 0, shot 1, first_frame preserved
    const round1 = prepareWorkflowJson(baseWorkflow, "p1", 101, "root.png", "", {}, {
      shotNumber: 1
    });
    expect(round1.latentOutputNodeId).toBe("7");
    expect(round1.workflow["2"].inputs.value).toBe(1);
    expect(round1.workflow["3"].inputs).toEqual({ latent_path: "", clip_index: 0, folder: "input" });
    expect(round1.workflow["4"].inputs).toEqual({ latent_path: "", clip_index: 0, folder: "input" });
    expect(round1.workflow["5"].inputs.first_frame).toEqual(["1", 0]);
    expect(round1.workflow["6"].inputs.first_frame).toEqual(["1", 0]);

    // Round 2+: inputLatent + keystoneLatent -> clip_index 1, folder input, first_frame removed while keeping width/height
    const round2 = prepareWorkflowJson(baseWorkflow, "p2", 202, "root.png", "", {}, {
      inputLatent: "parent_latent.safetensors",
      keystoneLatent: "round1_keystone.safetensors",
      shotNumber: 3
    });
    expect(round2.workflow["2"].inputs.value).toBe(3);
    expect(round2.workflow["3"].inputs).toEqual({ latent_path: "parent_latent.safetensors", clip_index: 1, folder: "input" });
    expect(round2.workflow["4"].inputs).toEqual({ latent_path: "round1_keystone.safetensors", clip_index: 1, folder: "input" });
    expect(round2.workflow["5"].inputs.first_frame).toBeUndefined();
    expect(round2.workflow["5"].inputs.width).toEqual(["1", 2]);
    expect(round2.workflow["6"].inputs.first_frame).toBeUndefined();
    expect(round2.workflow["6"].inputs.height).toEqual(["11", 1]);
  });

  it('populates APP_INPUT_VIDEO using file, video, or value keys', () => {
    const mockWorkflow = {
      "1": { "inputs": { "file": "" }, "class_type": "LoadVideo", "_meta": { "title": "APP_INPUT_VIDEO" } },
      "2": { "inputs": {}, "class_type": "SaveVideo", "_meta": { "title": "APP_OUTPUT_VIDEO" } }
    };

    const { workflow, foundInputVideo, videoOutputNodeId } = prepareWorkflowJson(
      mockWorkflow,
      "",
      77,
      "",
      undefined,
      {},
      { inputVideo: "uploaded_branch.mp4" }
    );

    expect(foundInputVideo).toBe(true);
    expect(videoOutputNodeId).toBe("2");
    expect(workflow["1"].inputs.file).toBe("uploaded_branch.mp4");
  });
});

