const fs = require('fs');
const path = require('path');
const { Web3 } = require('web3');

const TOTAL_ROUNDS = 1000;
const CONCURRENCY = 5;
const AMOUNT = '1';
const TIMELOCK_SECONDS = 3600;
const os = require('os');

const SAMPLE_INTERVAL_MS = 100;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readProcStat() {
  const content = fs.readFileSync('/proc/stat', 'utf8');
  const cpuLine = content.split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
  const total = cpuLine.reduce((a, b) => a + b, 0);
  return { total };
}

function readSelfStat() {
  const content = fs.readFileSync('/proc/self/stat', 'utf8');
  const parts = content.trim().split(' ');
  const utime = Number(parts[13]);
  const stime = Number(parts[14]);
  return { proc: utime + stime };
}

function readStatusValueKB(key) {
  const content = fs.readFileSync('/proc/self/status', 'utf8');
  const line = content.split('\n').find((l) => l.startsWith(key + ':'));
  if (!line) return 0;
  const m = line.match(/(\d+)/);
  return m ? Number(m[1]) : 0;
}

async function getCpuPercentSample(prev) {
  const nowProc = readSelfStat();
  const nowCpu = readProcStat();

  if (!prev) {
    return {
      sample: {
        proc: nowProc.proc,
        total: nowCpu.total
      },
      cpuPercent: 0
    };
  }

  const procDelta = nowProc.proc - prev.proc;
  const totalDelta = nowCpu.total - prev.total;

  let cpuPercent = 0;
  if (totalDelta > 0) {
    cpuPercent = (procDelta / totalDelta) * os.cpus().length * 100;
  }

  return {
    sample: {
      proc: nowProc.proc,
      total: nowCpu.total
    },
    cpuPercent
  };
}

function getMemorySnapshot() {
  const mem = process.memoryUsage();

  const vmRssKB = readStatusValueKB('VmRSS');
  const vmHwmKB = readStatusValueKB('VmHWM');

  return {
    rssBytes: mem.rss,
    heapTotalBytes: mem.heapTotal,
    heapUsedBytes: mem.heapUsed,
    externalBytes: mem.external,
    arrayBuffersBytes: mem.arrayBuffers,
    vmRssKB,
    vmHwmKB
  };
}

function formatMB(bytes) {
  return (bytes / 1024 / 1024).toFixed(2);
}

function createResourceSampler(intervalMs = SAMPLE_INTERVAL_MS) {
  const samples = [];
  let timer = null;
  let prevCpu = null;
  let maxCpuPercent = 0;
  let maxVmRssKB = 0;
  let maxHeapUsedBytes = 0;

  async function tick() {
    try {
      const cpuInfo = await getCpuPercentSample(prevCpu);
      prevCpu = cpuInfo.sample;

      const mem = getMemorySnapshot();

      if (cpuInfo.cpuPercent > maxCpuPercent) maxCpuPercent = cpuInfo.cpuPercent;
      if (mem.vmRssKB > maxVmRssKB) maxVmRssKB = mem.vmRssKB;
      if (mem.heapUsedBytes > maxHeapUsedBytes) maxHeapUsedBytes = mem.heapUsedBytes;

      samples.push({
        ts: Date.now(),
        isoTime: new Date().toISOString(),
        cpuPercent: Number(cpuInfo.cpuPercent.toFixed(2)),
        vmRssKB: mem.vmRssKB,
        vmHwmKB: mem.vmHwmKB,
        rssBytes: mem.rssBytes,
        heapUsedBytes: mem.heapUsedBytes,
        heapTotalBytes: mem.heapTotalBytes,
        externalBytes: mem.externalBytes
      });
    } catch (err) {
      samples.push({
        ts: Date.now(),
        isoTime: new Date().toISOString(),
        error: err.message || String(err)
      });
    }
  }

  return {
    async start() {
      const initCpu = await getCpuPercentSample(null);
      prevCpu = initCpu.sample;
      await tick();
      timer = setInterval(() => {
        tick().catch(() => {});
      }, intervalMs);
    },

    async stop() {
      if (timer) clearInterval(timer);
      await tick();
    },

    getSummary() {
      const valid = samples.filter((s) => typeof s.cpuPercent === 'number');
      const avgCpu =
        valid.length > 0
          ? valid.reduce((a, b) => a + b.cpuPercent, 0) / valid.length
          : 0;

      return {
        sampleCount: samples.length,
        avgCpuPercent: Number(avgCpu.toFixed(2)),
        maxCpuPercent: Number(maxCpuPercent.toFixed(2)),
        maxVmRssKB,
        maxHeapUsedBytes
      };
    },

    getSamples() {
      return samples;
    }
  };
}

function escapeCsvValue(value) {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function writeSamplesToCsv(filePath, samples) {
  const headers = [
    'ts',
    'isoTime',
    'cpuPercent',
    'vmRssKB',
    'vmHwmKB',
    'rssBytes',
    'heapUsedBytes',
    'heapTotalBytes',
    'externalBytes',
    'error'
  ];

  const lines = [headers.join(',')];

  for (const s of samples) {
    const row = headers.map((key) => escapeCsvValue(s[key]));
    lines.push(row.join(','));
  }

  fs.writeFileSync(filePath, lines.join('\n'), 'utf8');
}

// 每隔多少轮打印一次进度
const LOG_EVERY = 10;

const preimage =
  '0x47656d696e695365637265743230323600000000000000000000000000000000';
const hashLock =
  '0xcae3edcbd8afc3e3921154a6f6b318511a28e6cb99bcb1109b9ffcd39e76efb0';

function toId(n) {
  return '0x' + BigInt(n).toString(16).padStart(64, '0');
}

async function main() {
  const addresses = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'addresses.json'), 'utf8')
  );

  const web3 = new Web3(addresses.rpcUrl);
  const tokenAddress = addresses.tokenAddress;
  const htlcAddress = addresses.htlcAddress;

  const tokenAbi = JSON.parse(
    fs.readFileSync('./build/contracts_5_erc20access_sol_AMyToken.abi', 'utf8')
  );
  const htlcAbi = JSON.parse(
    fs.readFileSync('./build/contracts_1_Storage_sol_DualHTLC.abi', 'utf8')
  );

  const token = new web3.eth.Contract(tokenAbi, tokenAddress);
  const htlc = new web3.eth.Contract(htlcAbi, htlcAddress);

  const accounts = await web3.eth.getAccounts();
  const user = accounts[1];

  console.log('user =', user);
  console.log('token =', tokenAddress);
  console.log('htlc  =', htlcAddress);
  console.log('TOTAL_ROUNDS =', TOTAL_ROUNDS);
  console.log('CONCURRENCY  =', CONCURRENCY);

  const balanceBefore = BigInt(await token.methods.balanceOf(user).call());
  const allowanceBefore = BigInt(await token.methods.allowance(user, htlcAddress).call());
  const nextTargetIdBefore = BigInt(await htlc.methods.nextTargetId().call());
  const nextSourceIdBefore = BigInt(await htlc.methods.nextSourceId().call());

  console.log('\n=== Initial State ===');
  console.log('user balance        =', balanceBefore.toString());
  console.log('allowance before    =', allowanceBefore.toString());
  console.log('nextTargetId before =', nextTargetIdBefore.toString());
  console.log('nextSourceId before =', nextSourceIdBefore.toString());

  const neededAllowance = BigInt(TOTAL_ROUNDS) * BigInt(AMOUNT);
  let approveGas = 0n;

  if (allowanceBefore < neededAllowance) {
    const approveReceipt = await token.methods
      .approve(htlcAddress, (neededAllowance * 10n).toString())
      .send({
        from: user,
        gas: 300000
      });

    approveGas = BigInt(approveReceipt.gasUsed);
    console.log('\napprove once gas =', approveReceipt.gasUsed.toString());
  } else {
    console.log('\nSkip approve: allowance already enough');
  }

  let nextNonce = BigInt(await web3.eth.getTransactionCount(user, 'pending'));
  function allocNonce() {
    const n = nextNonce;
    nextNonce += 1n;
    return n.toString();
  }

  const results = [];
  const errors = [];
  let finished = 0;

  async function runOneRound(roundIndex) {
    const targetId = toId(nextTargetIdBefore + BigInt(roundIndex));
    const sourceId = toId(nextSourceIdBefore + BigInt(roundIndex));

    try {
      const receipt1 = await htlc.methods
        .targetInitiateHTLC(user, AMOUNT, hashLock, TIMELOCK_SECONDS)
        .send({
          from: user,
          gas: 500000,
          nonce: allocNonce()
        });

      const receipt2 = await htlc.methods
        .sourceInitiateHTLC(user, AMOUNT, hashLock, TIMELOCK_SECONDS)
        .send({
          from: user,
          gas: 500000,
          nonce: allocNonce()
        });

      const receipt3 = await htlc.methods
        .targetWithdraw(targetId, preimage)
        .send({
          from: user,
          gas: 500000,
          nonce: allocNonce()
        });

      const gasTargetInitiate = BigInt(receipt1.gasUsed);
      const gasSourceInitiate = BigInt(receipt2.gasUsed);
      const gasTargetWithdraw = BigInt(receipt3.gasUsed);
      const gasTotal = gasTargetInitiate + gasSourceInitiate + gasTargetWithdraw;

      results.push({
        round: roundIndex + 1,
        targetId,
        sourceId,
        gasTargetInitiate: gasTargetInitiate.toString(),
        gasSourceInitiate: gasSourceInitiate.toString(),
        gasTargetWithdraw: gasTargetWithdraw.toString(),
        gasTotal: gasTotal.toString(),
        tx1: receipt1.transactionHash,
        tx2: receipt2.transactionHash,
        tx3: receipt3.transactionHash
      });
    } catch (err) {
      errors.push({
        round: roundIndex + 1,
        targetId,
        sourceId,
        error: err?.message || String(err)
      });
    } finally {
      finished += 1;
      if (finished % LOG_EVERY === 0 || finished === TOTAL_ROUNDS) {
        const elapsedMsSoFar = Date.now() - benchmarkStartTs;

        progressStats.push({
          finished,
          totalRounds: TOTAL_ROUNDS,
          elapsedMs: elapsedMsSoFar,
          elapsedSeconds: Number((elapsedMsSoFar / 1000).toFixed(2))
        });

        console.log(
          `progress: ${finished}/${TOTAL_ROUNDS}, elapsed=${elapsedMsSoFar} ms (${(elapsedMsSoFar / 1000).toFixed(2)} s)`
        );
      }
    }
  }

  async function runWithConcurrency(total, concurrency) {
    let current = 0;

    async function worker() {
      while (true) {
        const idx = current;
        current += 1;
        if (idx >= total) break;
        await runOneRound(idx);
      }
    }

    const workers = Array.from({ length: concurrency }, () => worker());
    await Promise.all(workers);
  }

  console.log('\n=== Start benchmark ===');
  const progressStats = [];
  const beforeResource = getMemorySnapshot();

  const sampler = createResourceSampler(100);
  await sampler.start();

  const benchmarkStartTs = Date.now();
  const t0 = benchmarkStartTs;

  await runWithConcurrency(TOTAL_ROUNDS, CONCURRENCY);

  const t1 = Date.now();
  await sampler.stop();

  const afterResource = getMemorySnapshot();
  const resourceSummary = sampler.getSummary();
  const resourceSamples = sampler.getSamples();

  const balanceAfter = BigInt(await token.methods.balanceOf(user).call());
  const htlcBalanceAfter = BigInt(await token.methods.balanceOf(htlcAddress).call());
  const nextTargetIdAfter = BigInt(await htlc.methods.nextTargetId().call());
  const nextSourceIdAfter = BigInt(await htlc.methods.nextSourceId().call());

  const totalGasAll = results.reduce((acc, r) => acc + BigInt(r.gasTotal), 0n);
  const avgGasPerRound =
    results.length > 0 ? totalGasAll / BigInt(results.length) : 0n;

  console.log('\n=== Benchmark finished ===');
  console.log('elapsed ms   =', t1 - t0);
  console.log('success cnt  =', results.length);
  console.log('error cnt    =', errors.length);
  console.log('total gas all =', totalGasAll.toString());
  console.log('avg gas per round =', avgGasPerRound.toString());
  console.log('approve gas once =', approveGas.toString());

  console.log('\n=== Final State ===');
  console.log('user balance        =', balanceAfter.toString());
  console.log('htlc balance        =', htlcBalanceAfter.toString());
  console.log('nextTargetId after  =', nextTargetIdAfter.toString());
  console.log('nextSourceId after  =', nextSourceIdAfter.toString());

  console.log('\n=== Resource Summary ===');
  console.log('before VmRSS KB      =', beforeResource.vmRssKB);
  console.log('before VmHWM KB      =', beforeResource.vmHwmKB);
  console.log('before heapUsed MB   =', formatMB(beforeResource.heapUsedBytes));

  console.log('after VmRSS KB       =', afterResource.vmRssKB);
  console.log('after VmHWM KB       =', afterResource.vmHwmKB);
  console.log('after heapUsed MB    =', formatMB(afterResource.heapUsedBytes));

  console.log('avg CPU %            =', resourceSummary.avgCpuPercent);
  console.log('max CPU %            =', resourceSummary.maxCpuPercent);
  console.log('max VmRSS KB         =', resourceSummary.maxVmRssKB);
  console.log('max heapUsed MB      =', formatMB(resourceSummary.maxHeapUsedBytes));
  console.log('sample count         =', resourceSummary.sampleCount);

  fs.writeFileSync(
    path.join(__dirname, 'benchmark_result.json'),
    JSON.stringify(
      {
        rpcUrl: addresses.rpcUrl,
        tokenAddress,
        htlcAddress,
        totalRounds: TOTAL_ROUNDS,
        concurrency: CONCURRENCY,
        amount: AMOUNT,
        timelockSeconds: TIMELOCK_SECONDS,
        elapsedMs: t1 - t0,
        successCount: results.length,
        errorCount: errors.length,
        approveGasOnce: approveGas.toString(),
        totalGasAll: totalGasAll.toString(),
        averageGasPerRound: avgGasPerRound.toString(),
        initialState: {
          userBalance: balanceBefore.toString(),
          allowanceBefore: allowanceBefore.toString(),
          nextTargetIdBefore: nextTargetIdBefore.toString(),
          nextSourceIdBefore: nextSourceIdBefore.toString()
        },
        finalState: {
          userBalance: balanceAfter.toString(),
          htlcBalance: htlcBalanceAfter.toString(),
          nextTargetIdAfter: nextTargetIdAfter.toString(),
          nextSourceIdAfter: nextSourceIdAfter.toString()
        },
        resource: {
          before: beforeResource,
          after: afterResource,
          summary: resourceSummary,
          samples: resourceSamples
        },
        progressStats,
        results,
        errors
      },
      null,
      2
    )
  );

  const cpuCsvPath = path.join(__dirname, 'cpu_samples.csv');
  writeSamplesToCsv(cpuCsvPath, resourceSamples);

  console.log('\nResults saved to benchmark_result.json');
  console.log(`CPU samples saved to ${cpuCsvPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});