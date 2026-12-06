import { EventEmitter } from 'events';
import {
  ComfyWsClient,
  uploadImageToComfy,
  uploadLatentToComfy,
  uploadVideoToComfy,
  queuePromptToComfy,
  downloadComfyFile,
  getComfyPromptHistory,
  interruptComfy
} from './client.js';
import { prepareWorkflowJson } from './workflow.js';

export function normalizeServerEntry(entry) {
  if (typeof entry === 'string') {
    return { url: entry.trim(), supportedWorkflows: [] };
  }
  if (entry && typeof entry === 'object' && entry.url) {
    const workflows = Array.isArray(entry.supportedWorkflows)
      ? entry.supportedWorkflows
      : (Array.isArray(entry.workflows) ? entry.workflows : []);
    return {
      url: entry.url.trim(),
      supportedWorkflows: workflows.map(w => String(w).trim()).filter(Boolean)
    };
  }
  return null;
}

export function isWorkflowSupported(serverEntryOrUrl, workflowIdentifier, workflows = []) {
  let supported = [];
  if (typeof serverEntryOrUrl === 'string') {
    supported = [];
  } else if (serverEntryOrUrl && typeof serverEntryOrUrl === 'object') {
    supported = Array.isArray(serverEntryOrUrl.supportedWorkflows)
      ? serverEntryOrUrl.supportedWorkflows
      : (Array.isArray(serverEntryOrUrl.workflows) ? serverEntryOrUrl.workflows : []);
  }

  if (!supported || supported.length === 0 || supported.includes('*')) {
    return true;
  }

  if (!workflowIdentifier) return true;

  const target = String(workflowIdentifier).toLowerCase();
  // Direct match (case-insensitive)
  if (supported.some(w => String(w).toLowerCase() === target)) {
    return true;
  }

  // Cross-reference with configured workflows display name / file
  if (Array.isArray(workflows)) {
    for (const wf of workflows) {
      if (wf.file && wf.file.toLowerCase() === target) {
        if (wf.name && supported.some(w => String(w).toLowerCase() === wf.name.toLowerCase())) {
          return true;
        }
      }
      if (wf.name && wf.name.toLowerCase() === target) {
        if (wf.file && supported.some(w => String(w).toLowerCase() === wf.file.toLowerCase())) {
          return true;
        }
      }
    }
  }

  return false;
}

export class ComfyServerPool extends EventEmitter {
  constructor(options = {}) {
    super();
    const rawServers = options.servers || [];
    this.serverEntries = new Map();
    this.servers = [];

    for (const raw of rawServers) {
      const norm = normalizeServerEntry(raw);
      if (norm && norm.url) {
        this.serverEntries.set(norm.url, norm);
        if (!this.servers.includes(norm.url)) {
          this.servers.push(norm.url);
        }
      }
    }

    this.recoveryTimeoutMs = options.recoveryTimeoutMs || 60000;
    this.telemetryIntervalMs = options.telemetryIntervalMs || 5000;
    this.historyRetryMaxTimeMs = options.historyRetryMaxTimeMs !== undefined ? options.historyRetryMaxTimeMs : 30000;
    this.watchdogIntervalMs = options.watchdogIntervalMs !== undefined ? options.watchdogIntervalMs : 10000;
    this.jobInactivityTimeoutMs = options.jobInactivityTimeoutMs !== undefined ? options.jobInactivityTimeoutMs : (process.env.NODE_ENV === 'test' ? 0 : 15 * 60 * 1000);

    this.activeClients = new Map(); // serverUrl -> ComfyWsClient
    this.serverStates = options.serverStates || new Map();  // serverUrl -> state object
    this.getTrackedPromptIds = options.getTrackedPromptIds || (() => new Set());
    
    this.telemetryInterval = null;
    this.watchdogInterval = null;
    this.isPolling = false;

    // Initialize state objects for all servers
    for (const url of this.servers) {
      this.getOrCreateServerState(url);
    }
  }

  // Encapsulated API queries & controls
  isServerAvailable(serverUrl) {
    const state = this.serverStates.get(serverUrl);
    return Boolean(state && state.status === 'connected' && !state.activeJob);
  }

  isWorkflowSupported(serverUrl, workflowIdentifier, workflows = []) {
    const entry = this.serverEntries.get(serverUrl);
    if (!entry) return true;
    return isWorkflowSupported(entry, workflowIdentifier, workflows);
  }

  getServerState(serverUrl) {
    const state = this.serverStates.get(serverUrl);
    if (!state) return null;
    const entry = this.serverEntries.get(serverUrl);
    return {
      status: state.status,
      activeJob: state.activeJob ? { ...state.activeJob } : null,
      cpuTemp: state.cpuTemp,
      gpuTemp: state.gpuTemp,
      supportedWorkflows: entry?.supportedWorkflows || []
    };
  }

  getHealthList() {
    return this.servers.map(url => {
      const state = this.getOrCreateServerState(url);
      const entry = this.serverEntries.get(url);
      return {
        url,
        status: state.status,
        activeJob: state.activeJob ? (state.activeJob.nodeId || state.activeJob.rootId || state.activeJob.id) : null,
        cpuTemp: state.cpuTemp,
        gpuTemp: state.gpuTemp,
        supportedWorkflows: entry?.supportedWorkflows || []
      };
    });
  }

  async interruptJobs(predicateFn) {
    let interrupted = false;
    for (const [serverUrl, state] of this.serverStates.entries()) {
      if (state.activeJob && predicateFn(state.activeJob)) {
        await this.cancel(serverUrl, state.activeJob.id);
        interrupted = true;
      }
    }
    return interrupted;
  }

  // Overridable API methods
  prepareWorkflow(workflowTemplate, prompt, seed, inputImageName, negativePrompt, extraInputImages, continuityOptions) {
    return prepareWorkflowJson(workflowTemplate, prompt, seed, inputImageName, negativePrompt, extraInputImages, continuityOptions);
  }

  async uploadImage(serverUrl, fileBuffer, filename) {
    return uploadImageToComfy(serverUrl, fileBuffer, filename);
  }

  async uploadLatent(serverUrl, fileBuffer, filename) {
    return uploadLatentToComfy(serverUrl, fileBuffer, filename);
  }

  async uploadVideo(serverUrl, fileBuffer, filename) {
    return uploadVideoToComfy(serverUrl, fileBuffer, filename);
  }

  async queuePrompt(serverUrl, workflow, clientId) {
    return queuePromptToComfy(serverUrl, workflow, clientId);
  }

  async downloadFile(serverUrl, filename, subfolder, type, localDestPath) {
    return downloadComfyFile(serverUrl, filename, subfolder, type, localDestPath, 120000);
  }

  async getPromptHistory(serverUrl, promptId) {
    return getComfyPromptHistory(serverUrl, promptId);
  }

  async interrupt(serverUrl) {
    return interruptComfy(serverUrl);
  }

  getOrCreateServerState(serverUrl) {
    if (!this.serverStates.has(serverUrl)) {
      this.serverStates.set(serverUrl, {
        status: 'offline',
        activeJob: null,
        activePromise: null,
        disconnectTimer: null,
        cpuTemp: null,
        gpuTemp: null
      });
    }
    return this.serverStates.get(serverUrl);
  }

  syncServers(newServers) {
    const rawServers = newServers || [];
    this.serverEntries.clear();
    const newServerUrls = [];

    for (const raw of rawServers) {
      const norm = normalizeServerEntry(raw);
      if (norm && norm.url) {
        this.serverEntries.set(norm.url, norm);
        if (!newServerUrls.includes(norm.url)) {
          newServerUrls.push(norm.url);
        }
      }
    }

    this.servers = newServerUrls;
    const configuredServers = new Set(this.servers);

    // Clean up unconfigured servers
    for (const [url, client] of this.activeClients.entries()) {
      if (!configuredServers.has(url)) {
        console.log(`[QueuePool] Disconnecting client for unconfigured server: ${url}`);
        try {
          client.disconnect();
        } catch (err) {
          console.error(`Error disconnecting client for ${url}:`, err);
        }
        this.activeClients.delete(url);
        
        const state = this.serverStates.get(url);
        if (state && state.disconnectTimer) {
          clearTimeout(state.disconnectTimer);
        }
        this.serverStates.delete(url);
      }
    }

    // Initialize configured servers
    for (const url of this.servers) {
      this.getOrCreateServerState(url);
      this.getClient(url);
    }
  }

  getClient(serverUrl) {
    if (this.activeClients.has(serverUrl)) {
      return this.activeClients.get(serverUrl);
    }

    const state = this.getOrCreateServerState(serverUrl);
    const clientId = `pool-client-${Math.random().toString(36).substring(2, 10)}`;
    const client = new ComfyWsClient(serverUrl, clientId);

    if (client.isConnected) {
      state.status = 'connected';
    }

    let isReconnection = false;

    client.on('connected', () => {
      console.log(`[QueuePool] WebSocket connected for ${serverUrl}`);
      state.status = 'connected';
      if (state.disconnectTimer) {
        clearTimeout(state.disconnectTimer);
        state.disconnectTimer = null;
      }
      this.sweepOrphanedPrompts(serverUrl);
      if (isReconnection) {
        this.verifyActiveJobState(serverUrl, true);
      }
      isReconnection = true;
      this.emit('serverConnected', serverUrl);
    });

    client.on('disconnected', () => {
      state.status = 'disconnected';
      this.emit('serverDisconnected', serverUrl);

      if (state.activeJob) {
        if (state.disconnectTimer) {
          clearTimeout(state.disconnectTimer);
        }
        state.disconnectTimer = setTimeout(() => {
          state.status = 'offline';
          state.disconnectTimer = null;
          if (state.activeJob && state.activePromise) {
            console.log(`[QueuePool] Reconnection timeout expired for ${serverUrl}. Failing active job.`);
            state.activePromise.onFailure(new Error('Connection to ComfyUI server lost'));
          }
        }, this.recoveryTimeoutMs);
      }
    });

    client.on('error', (err) => {
      this.emit('serverError', { serverUrl, error: err });
    });

    client.connect();
    this.activeClients.set(serverUrl, client);
    return client;
  }

  start() {
    if (this.isPolling) return;
    this.isPolling = true;

    const pollAll = async () => {
      if (!this.servers) return;

      await Promise.all(this.servers.map(url => this.pollServerTelemetry(url)));
      const healthList = this.getHealthList();
      this.emit('telemetry', healthList);
    };

    pollAll();
    this.telemetryInterval = setInterval(pollAll, this.telemetryIntervalMs);

    if (this.watchdogIntervalMs > 0) {
      this.watchdogInterval = setInterval(() => {
        this.pollWatchdog().catch(err => {
          console.error('[QueuePool] Unhandled error in pollWatchdog:', err);
        });
      }, this.watchdogIntervalMs);
    }
  }

  stop() {
    this.isPolling = false;
    if (this.telemetryInterval) {
      clearInterval(this.telemetryInterval);
      this.telemetryInterval = null;
    }
    if (this.watchdogInterval) {
      clearInterval(this.watchdogInterval);
      this.watchdogInterval = null;
    }
    for (const state of this.serverStates.values()) {
      if (state.disconnectTimer) {
        clearTimeout(state.disconnectTimer);
        state.disconnectTimer = null;
      }
      if (state.activePromise) {
        try {
          state.activePromise.reject(new Error('Queue reset'));
        } catch (e) {}
      }
    }
    this.serverStates.clear();
    for (const client of this.activeClients.values()) {
      try {
        client.disconnect();
      } catch (err) {
        console.error('Error disconnecting ComfyWsClient:', err);
      }
    }
    this.activeClients.clear();
  }

  async pollServerTelemetry(serverUrl) {
    const state = this.getOrCreateServerState(serverUrl);
    if (state.status !== 'connected') {
      state.cpuTemp = null;
      state.gpuTemp = null;
      return;
    }

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 2000);
      const res = await fetch(`${serverUrl}/custom_comfy_monitoring/temp`, { signal: controller.signal });
      clearTimeout(timeoutId);
      if (res.ok) {
        const data = await res.json();
        state.cpuTemp = data.cpuTemp !== undefined ? data.cpuTemp : null;
        state.gpuTemp = data.gpuTemp !== undefined ? data.gpuTemp : null;
      } else {
        state.cpuTemp = null;
        state.gpuTemp = null;
      }
    } catch (err) {
      state.cpuTemp = null;
      state.gpuTemp = null;
    }
  }

  async sweepOrphanedPrompts(serverUrl) {
    try {
      const state = this.serverStates.get(serverUrl);
      // If server currently has an active job, do not sweep/interrupt running prompts
      if (state && state.activeJob) {
        return;
      }

      const res = await fetch(`${serverUrl}/queue`);
      if (!res.ok) return;

      const q = await res.json();
      const running = q.queue_running || [];
      const pending = q.queue_pending || [];

      const comfyPromptIds = [];
      const runningPromptIds = new Set();

      for (const p of running) {
        let pid = Array.isArray(p) ? p[1] : (p?.prompt_id || p?.[0]);
        if (pid) {
          comfyPromptIds.push(pid);
          runningPromptIds.add(pid);
        }
      }

      for (const p of pending) {
        let pid = Array.isArray(p) ? p[1] : (p?.prompt_id || p?.[0]);
        if (pid) {
          comfyPromptIds.push(pid);
        }
      }

      const trackedPromptIds = new Set(this.getTrackedPromptIds());
      for (const st of this.serverStates.values()) {
        if (st.activeJob && st.activeJob.promptId) {
          trackedPromptIds.add(st.activeJob.promptId);
        }
      }

      const orphanedPromptIds = comfyPromptIds.filter(pid => !trackedPromptIds.has(pid));

      if (orphanedPromptIds.length > 0) {
        console.log(`[QueuePool] Found ${orphanedPromptIds.length} orphaned ComfyUI prompt(s) on ${serverUrl}. Sweeping...`);
        for (const promptId of orphanedPromptIds) {
          if (runningPromptIds.has(promptId)) {
            await this.interrupt(serverUrl);
          }
          try {
            await fetch(`${serverUrl}/queue`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ delete: [promptId] })
            });
          } catch (e) {}
        }
      }
    } catch (err) {}
  }

  async pollWatchdog() {
    if (!this.servers || this.servers.length === 0) return;
    for (const url of this.servers) {
      const state = this.serverStates.get(url);
      if (state && state.activeJob && state.activeJob.promptId) {
        // Stagnation timeout check: interrupt frozen jobs with no progress
        if (this.jobInactivityTimeoutMs > 0 && state.lastActivityTime) {
          if (Date.now() - state.lastActivityTime > this.jobInactivityTimeoutMs) {
            console.warn(`[QueuePool] Job ${state.activeJob.id} on ${url} has been stagnant for ${Math.round((Date.now() - state.lastActivityTime) / 1000)}s without progress. Interrupting...`);
            try {
              await this.interrupt(url);
            } catch (err) {}
            if (state.activePromise) {
              state.activePromise.onFailure(new Error(`Job timed out after ${Math.round(this.jobInactivityTimeoutMs / 60000)} minutes of inactivity`));
            }
            continue;
          }
        }

        try {
          await this.verifyActiveJobState(url, false);
        } catch (err) {
          console.error(`[QueuePool] Watchdog error checking ${url}:`, err);
        }
      }
    }
  }

  async checkPromptStatus(comfyUrl, promptId) {
    const isPromptInQueueList = (list, pid) => {
      if (!Array.isArray(list)) return false;
      return list.some(item => {
        if (!item) return false;
        if (typeof item === 'string') return item === pid;
        if (Array.isArray(item)) {
          return item.some(elem => elem === pid || elem?.prompt_id === pid || elem?.id === pid);
        }
        if (typeof item === 'object') {
          return item.prompt_id === pid || item.id === pid || item[1] === pid || item[0] === pid;
        }
        return false;
      });
    };

    let queueChecked = false;
    try {
      const res = await fetch(`${comfyUrl}/queue`, { signal: AbortSignal.timeout(5000) });
      queueChecked = true;
      if (res.ok) {
        const q = await res.json();
        const running = q.queue_running || [];
        const pending = q.queue_pending || [];
        if (isPromptInQueueList(running, promptId) || isPromptInQueueList(pending, promptId)) {
          return 'running';
        }
      }
    } catch (err) {}

    let historyChecked = false;
    try {
      const res = await fetch(`${comfyUrl}/history/${promptId}`, { signal: AbortSignal.timeout(5000) });
      historyChecked = true;
      if (res.ok) {
        const hist = await res.json();
        let promptHistory = hist ? hist[promptId] : null;

        // Fallback: if single item endpoint didn't contain promptId, fetch recent history list
        if (!promptHistory && typeof hist === 'object' && hist) {
          try {
            const fullHistRes = await fetch(`${comfyUrl}/history?max_items=100`, { signal: AbortSignal.timeout(5000) });
            if (fullHistRes.ok) {
              const fullHist = await fullHistRes.json();
              if (fullHist && fullHist[promptId]) {
                promptHistory = fullHist[promptId];
              }
            }
          } catch (e) {}
        }

        if (promptHistory) {
          if (promptHistory.status) {
            return promptHistory.status.status_str === 'success' ? 'completed' : 'failed';
          }
          return 'completed';
        } else if (hist && hist.outputs) {
          return 'completed';
        }
      }
    } catch (err) {}

    // If HTTP calls failed/timed out due to network latency or GPU load, status is unknown
    if (!queueChecked || !historyChecked) {
      return 'unknown';
    }

    return 'lost';
  }

  async verifyActiveJobState(serverUrl, isReconnection = false, maxRetries = 3) {
    const state = this.getOrCreateServerState(serverUrl);
    if (!state || !state.activeJob || !state.activeJob.promptId) return;

    const { promptId } = state.activeJob;
    console.log(`[QueuePool] Verifying active job state for promptId: ${promptId} on ${serverUrl}`);

    let status = await this.checkPromptStatus(serverUrl, promptId);

    const isTest = process.env.NODE_ENV === 'test' || process.env.VITEST;
    const retryDelayMs = isTest ? 0 : 1000;

    while ((status === 'lost' || status === 'unknown') && (state.lostCount || 0) < maxRetries) {
      state.lostCount = (state.lostCount || 0) + 1;
      console.log(`[QueuePool] Job promptId ${promptId} returned '${status}' (attempt ${state.lostCount}/${maxRetries}) on ${serverUrl}. Retrying status check...`);
      if (state.lostCount < maxRetries) {
        if (retryDelayMs > 0) {
          await new Promise(r => setTimeout(r, retryDelayMs));
        }
        status = await this.checkPromptStatus(serverUrl, promptId);
      }
    }

    console.log(`[QueuePool] Verified active job status on ComfyUI ${serverUrl}: ${status}`);

    if (state.activePromise) {
      if (status === 'completed') {
        state.lostCount = 0;
        state.activePromise.onSuccess(promptId);
      } else if (status === 'failed') {
        state.lostCount = 0;
        let errorMsg = 'ComfyUI job failed or was interrupted';
        try {
          const history = await this.getPromptHistory(serverUrl, promptId);
          if (history && history.status) {
            const s = history.status;
            if (s.status_str === 'error' && s.messages) {
              const errMessage = s.messages.find(m => m[0] === 'execution_error');
              if (errMessage && errMessage[1]) {
                const exception = errMessage[1];
                errorMsg = exception.exception_message ? `${exception.exception_type || 'Error'}: ${exception.exception_message}` : JSON.stringify(exception);
              }
            }
          }
        } catch (err) {}
        state.activePromise.onFailure(new Error(errorMsg));
      } else if (status === 'running' || status === 'unknown') {
        state.lostCount = 0;
      } else if (status === 'lost') {
        state.lostCount = 0;
        try {
          await this.interrupt(serverUrl);
          await fetch(`${serverUrl}/queue`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ delete: [promptId] })
          });
        } catch (e) {}
        state.activePromise.onFailure(new Error('ComfyUI job lost on reconnect/crash'));
      }
    }
  }

  dispatch(serverUrl, job) {
    const state = this.getOrCreateServerState(serverUrl);
    const wsClient = this.getClient(serverUrl);

    if (state.activeJob && state.activeJob.id !== job.id) {
      return Promise.reject(new Error(`Server ${serverUrl} is already busy with another job.`));
    }

    state.activeJob = job;

    return new Promise(async (resolve, reject) => {
      let promptId = null;
      let videoOutputNodeId = null;
      let imageOutputNodeId = null;
      let promptOutputNodeId = null;
      let latentOutputNodeId = null;
      let isSettled = false;
      let pendingEvents = [];

      const checkAborted = () => {
        if (!state.activeJob || state.activeJob.id !== job.id) {
          throw new Error('Job cancelled');
        }
      };

      const cleanup = () => {
        wsClient.off('progress', onProgress);
        wsClient.off('executing', onExecuting);
        wsClient.off('execution_error', onError);
        wsClient.off('execution_success', onSuccess);
        state.activeJob = null;
        state.activePromise = null;
      };

      const onProgress = (val, max, node, pid) => {
        if (!promptId) {
          pendingEvents.push({ type: 'progress', val, max, node, pid });
          return;
        }
        if (pid !== promptId) return;
        state.lastActivityTime = Date.now();
        const percent = Math.floor(35 + (val / max) * 45); // Scale between 35% and 80%
        this.emit('progress', { serverUrl, jobId: job.id, val, max, percent });
      };

      const onExecuting = (node, pid) => {
        if (!promptId) {
          pendingEvents.push({ type: 'executing', node, pid });
          return;
        }
        if (pid !== promptId) return;
        state.lastActivityTime = Date.now();
        this.emit('executing', { serverUrl, jobId: job.id, node });
      };

      const onError = (pid, exception) => {
        if (!promptId) {
          pendingEvents.push({ type: 'error', pid, exception });
          return;
        }
        if (pid !== promptId) return;
        if (isSettled) return;
        isSettled = true;
        cleanup();
        let errMsg = '';
        if (exception && typeof exception === 'object') {
          if (exception.exception_message) {
            errMsg = `${exception.exception_type || 'Error'}: ${exception.exception_message}`;
            if (exception.node_id && exception.node_type) {
              errMsg += ` (at Node ${exception.node_id} [${exception.node_type}])`;
            }
          } else {
            errMsg = JSON.stringify(exception);
          }
        } else {
          errMsg = String(exception);
        }
        reject(new Error(`ComfyUI execution error: ${errMsg}`));
      };

      const onSuccess = async (pid) => {
        if (!promptId) {
          pendingEvents.push({ type: 'success', pid });
          return;
        }
        if (pid !== promptId) return;
        if (isSettled) return;
        isSettled = true;
        cleanup();
        try {
          const outputNodeId = job.jobType === 'image' ? imageOutputNodeId : videoOutputNodeId;
          this.emit('downloading', { serverUrl, jobId: job.id });

          let history = null;
          let delay = 1000;
          let totalWaited = 0;
          while (true) {
            history = await this.getPromptHistory(serverUrl, promptId);
            if (history && history.outputs && history.outputs[outputNodeId]) {
              break;
            }
            if (totalWaited >= this.historyRetryMaxTimeMs) {
              break;
            }
            const nextWait = Math.min(delay, this.historyRetryMaxTimeMs - totalWaited);
            await new Promise(resolve => setTimeout(resolve, nextWait));
            totalWaited += nextWait;
            delay = Math.min(delay * 1.5, 10000);
          }

          if (!history || !history.outputs || !history.outputs[outputNodeId]) {
            throw new Error(`Could not find output node ${outputNodeId} in history`);
          }

          const outputNode = history.outputs[outputNodeId];
          const files = outputNode.gifs || outputNode.images || [];
          if (files.length === 0) {
            throw new Error('No files generated by output node');
          }

          const fileInfo = files[0];
          await this.downloadFile(
            serverUrl,
            fileInfo.filename,
            fileInfo.subfolder,
            fileInfo.type,
            job.outputDestPath
          );

          // Extract resolved wildcard prompt if promptOutputNodeId exists
          let resolvedPrompt = null;
          if (promptOutputNodeId && history.outputs[promptOutputNodeId]) {
            const promptNode = history.outputs[promptOutputNodeId];
            resolvedPrompt = promptNode.text || promptNode.string || null;
            if (Array.isArray(resolvedPrompt)) {
              resolvedPrompt = resolvedPrompt[0];
            }
          }

          let savedLatent = false;
          if (latentOutputNodeId && job.latentOutputDestPath && history.outputs[latentOutputNodeId]) {
            const latentFiles = history.outputs[latentOutputNodeId].latents || [];
            if (latentFiles.length > 0) {
              const latentInfo = latentFiles[0];
              await this.downloadFile(
                serverUrl,
                latentInfo.filename,
                latentInfo.subfolder,
                latentInfo.type,
                job.latentOutputDestPath
              );
              savedLatent = true;
            }
          }

          resolve({
            serverUrl,
            promptId,
            history,
            resolvedPrompt,
            savedLatent
          });
        } catch (err) {
          reject(err);
        }
      };

      state.activePromise = {
        resolve,
        reject,
        onSuccess: (pid) => {
          if (!isSettled) onSuccess(pid);
        },
        onFailure: (err) => {
          if (isSettled) return;
          isSettled = true;
          cleanup();
          reject(err);
        },
        reject: (err) => {
          if (isSettled) return;
          isSettled = true;
          cleanup();
          reject(err);
        }
      };

      try {
        let localInputImageName = '';
        let localInputVideoName = null;
        const localExtraInputImages = {};
        let localInputLatentName = null;
        let localKeystoneLatentName = null;

        if (!job.promptId && job.inputImage) {
          checkAborted();
          localInputImageName = await this.uploadImage(
            serverUrl,
            job.inputImage.buffer,
            job.inputImage.filename
          );
        }

        if (!job.promptId && job.inputVideo) {
          if (typeof job.inputVideo === 'string' && job.inputVideo.trim()) {
            localInputVideoName = job.inputVideo.trim();
          } else if (job.inputVideo.buffer && job.inputVideo.filename) {
            checkAborted();
            localInputVideoName = await this.uploadVideo(
              serverUrl,
              job.inputVideo.buffer,
              job.inputVideo.filename
            );
          }
        }

        if (!job.promptId && job.extraInputImages && typeof job.extraInputImages === 'object') {
          for (const [key, img] of Object.entries(job.extraInputImages)) {
            if (typeof img === 'string' && img.trim()) {
              localExtraInputImages[key] = img;
            } else if (img && img.buffer && img.filename) {
              checkAborted();
              localExtraInputImages[key] = await this.uploadImage(serverUrl, img.buffer, img.filename);
            }
          }
        }

        if (!job.promptId && job.inputLatent) {
          if (typeof job.inputLatent === 'string' && job.inputLatent.trim()) {
            localInputLatentName = job.inputLatent.trim();
          } else if (job.inputLatent.buffer && job.inputLatent.filename) {
            checkAborted();
            localInputLatentName = await this.uploadLatent(
              serverUrl,
              job.inputLatent.buffer,
              job.inputLatent.filename
            );
          }
        }

        if (!job.promptId && job.keystoneLatent) {
          const sameAsInput =
            job.keystoneLatent === job.inputLatent ||
            (typeof job.keystoneLatent === 'string' && job.keystoneLatent.trim() === localInputLatentName) ||
            (job.inputLatent?.filename && job.keystoneLatent?.filename === job.inputLatent.filename);
          if (sameAsInput && localInputLatentName) {
            localKeystoneLatentName = localInputLatentName;
          } else if (typeof job.keystoneLatent === 'string' && job.keystoneLatent.trim()) {
            localKeystoneLatentName = job.keystoneLatent.trim();
          } else if (job.keystoneLatent.buffer && job.keystoneLatent.filename) {
            checkAborted();
            localKeystoneLatentName = await this.uploadLatent(
              serverUrl,
              job.keystoneLatent.buffer,
              job.keystoneLatent.filename
            );
          }
        }

        checkAborted();
        let workflow;
        ({
          workflow,
          videoOutputNodeId,
          imageOutputNodeId,
          promptOutputNodeId,
          latentOutputNodeId
        } = this.prepareWorkflow(
          job.workflowTemplate,
          job.prompt,
          job.seed,
          localInputImageName,
          job.negativePrompt,
          localExtraInputImages,
          {
            inputLatent: localInputLatentName,
            keystoneLatent: localKeystoneLatentName,
            shotNumber: job.shotNumber,
            ...(localInputVideoName ? { inputVideo: localInputVideoName } : {})
          }
        ));

        checkAborted();

        // Register temporary WS listeners before queueing or adopting to avoid missing immediate events
        wsClient.on('progress', onProgress);
        wsClient.on('executing', onExecuting);
        wsClient.on('execution_error', onError);
        wsClient.on('execution_success', onSuccess);

        if (job.promptId) {
          promptId = job.promptId;
          state.lastActivityTime = Date.now();
          console.log(`[QueuePool] Adopting existing in-flight job ${job.id} (promptId: ${promptId}) on ${serverUrl}`);
          await this.verifyActiveJobState(serverUrl);
        } else {
          promptId = await this.queuePrompt(serverUrl, workflow, wsClient.clientId);
          job.promptId = promptId;
          state.lastActivityTime = Date.now();
          this.emit('queued', { serverUrl, jobId: job.id, promptId });

          // Flush any events buffered before promptId was returned
          for (const ev of pendingEvents) {
            if (ev.pid === promptId) {
              if (ev.type === 'progress') onProgress(ev.val, ev.max, ev.node, ev.pid);
              else if (ev.type === 'executing') onExecuting(ev.node, ev.pid);
              else if (ev.type === 'error') onError(ev.pid, ev.exception);
              else if (ev.type === 'success') onSuccess(ev.pid);
            }
          }
          pendingEvents = [];
        }

      } catch (err) {
        cleanup();
        reject(err);
      }
    });
  }

  async cancel(serverUrl, jobId) {
    const state = this.getOrCreateServerState(serverUrl);
    const job = state.activeJob;
    if (job && job.id === jobId) {
      if (state.activePromise) {
        state.activePromise.reject(new Error('Job cancelled'));
      }
      try {
        await this.interrupt(serverUrl);
      } catch (err) {
        console.error(`Failed to interrupt ComfyUI execution on ${serverUrl}:`, err.message);
      }
      return true;
    }
    return false;
  }
}
