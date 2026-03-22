const fs = require('fs');
const path = require('path');
const { Web3 } = require('web3');

const RPC_URL = 'http://127.0.0.1:8545';

// 你要跑多少轮
const TOTAL_ROUNDS = 100;

// 并发度：建议先 3、5、10 这种小一点的值
const CONCURRENCY = 5;

// 每轮金额
const AMOUNT = '1';
const TIMELOCK_SECONDS = 3600;

// 你的地址
// const tokenAddress = '0x3dF2b8232FF4c250E11B04f7D20Ba05d6960D954';
// const htlcAddress = '0x970D15CF5A4F019c564e4314168518272b6159E6';

// 固定 preimage / hashLock
const preimage =
  '0x47656d696e695365637265743230323600000000000000000000000000000000';
const hashLock =
  '0xcae3edcbd8afc3e3921154a6f6b318511a28e6cb99bcb1109b9ffcd39e76efb0';

function toId(n) {
  return '0x' + BigInt(n).toString(16).padStart(64, '0');
}

async function main() {
  const web3 = new Web3(RPC_URL);
  const addresses = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'addresses.json'), 'utf8')
  );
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

  const balanceBefore = await token.methods.balanceOf(user).call();
  const allowanceBefore = await token.methods.allowance(user, htlcAddress).call();
  const nextTargetIdBefore = BigInt(await htlc.methods.nextTargetId().call());
  const nextSourceIdBefore = BigInt(await htlc.methods.nextSourceId().call());

  console.log('\n=== Initial State ===');
  console.log('user balance          =', balanceBefore.toString());
  console.log('allowance before      =', allowanceBefore.toString());
  console.log('nextTargetId before   =', nextTargetIdBefore.toString());
  console.log('nextSourceId before   =', nextSourceIdBefore.toString());

  // 建议一次性大额 approve，避免每轮做 approve
  if (BigInt(allowanceBefore) < BigInt(TOTAL_ROUNDS)) {
    console.log('\n=== Approve large allowance once ===');
    const approveReceipt = await token.methods
      .approve(htlcAddress, (BigInt(TOTAL_ROUNDS) * 10n).toString())
      .send({
        from: user,
        gas: 300000
      });

    console.log('approve tx hash   =', approveReceipt.transactionHash);
    console.log('approve gasUsed   =', approveReceipt.gasUsed.toString());
  } else {
    console.log('\nSkip approve: allowance already enough');
  }

  // 用于并发时手动管理 nonce
  let nextNonce = BigInt(await web3.eth.getTransactionCount(user, 'pending'));

  function allocNonce() {
    const n = nextNonce;
    nextNonce += 1n;
    return n;
  }

  const results = [];
  const errors = [];

  async function runOneRound(roundIndex) {
    try {
      // 预测本轮 ID
      const targetId = toId(nextTargetIdBefore + BigInt(roundIndex));
      const sourceId = toId(nextSourceIdBefore + BigInt(roundIndex));

      // Step 1: targetInitiateHTLC
      const receipt1 = await htlc.methods
        .targetInitiateHTLC(user, AMOUNT, hashLock, TIMELOCK_SECONDS)
        .send({
          from: user,
          gas: 500000,
          nonce: allocNonce().toString()
        });

      // Step 2: sourceInitiateHTLC
      const receipt2 = await htlc.methods
        .sourceInitiateHTLC(user, AMOUNT, hashLock, TIMELOCK_SECONDS)
        .send({
          from: user,
          gas: 500000,
          nonce: allocNonce().toString()
        });

      // Step 3: targetWithdraw
      await htlc.methods.targetWithdraw(targetId, preimage).call({ from: user });

      const receipt3 = await htlc.methods
        .targetWithdraw(targetId, preimage)
        .send({
          from: user,
          gas: 500000,
          nonce: allocNonce().toString()
        });

      const totalGas =
        BigInt(receipt1.gasUsed) +
        BigInt(receipt2.gasUsed) +
        BigInt(receipt3.gasUsed);

      const result = {
        round: roundIndex + 1,
        targetId,
        sourceId,
        gasTargetInitiate: receipt1.gasUsed.toString(),
        gasSourceInitiate: receipt2.gasUsed.toString(),
        gasTargetWithdraw: receipt3.gasUsed.toString(),
        gasTotal: totalGas.toString(),
        tx1: receipt1.transactionHash,
        tx2: receipt2.transactionHash,
        tx3: receipt3.transactionHash
      };

      console.log(
        `[Round ${result.round}] success | target=${result.gasTargetInitiate} | source=${result.gasSourceInitiate} | withdraw=${result.gasTargetWithdraw} | total=${result.gasTotal}`
      );

      results.push(result);
    } catch (err) {
      console.error(`[Round ${roundIndex + 1}] failed`, err.message || err);
      errors.push({
        round: roundIndex + 1,
        error: err.message || String(err)
      });
    }
  }

  // 简单并发控制器
  async function runWithConcurrency(total, concurrency) {
    let current = 0;

    async function worker(workerId) {
      while (true) {
        const idx = current;
        current += 1;
        if (idx >= total) break;

        await runOneRound(idx);
      }
    }

    const workers = [];
    for (let i = 0; i < concurrency; i++) {
      workers.push(worker(i));
    }
    await Promise.all(workers);
  }

  console.log('\n=== Start benchmark ===');
  const t0 = Date.now();

  await runWithConcurrency(TOTAL_ROUNDS, CONCURRENCY);

  const t1 = Date.now();

  console.log('\n=== Benchmark finished ===');
  console.log('elapsed ms   =', t1 - t0);
  console.log('success cnt  =', results.length);
  console.log('error cnt    =', errors.length);

  const totalGasAll = results.reduce((acc, r) => acc + BigInt(r.gasTotal), 0n);
  console.log('total gas all =', totalGasAll.toString());

  if (results.length > 0) {
    console.log(
      'avg gas per round =',
      (totalGasAll / BigInt(results.length)).toString()
    );
  }

  const balanceAfter = await token.methods.balanceOf(user).call();
  const htlcBalanceAfter = await token.methods.balanceOf(htlcAddress).call();
  const nextTargetIdAfter = await htlc.methods.nextTargetId().call();
  const nextSourceIdAfter = await htlc.methods.nextSourceId().call();

  console.log('\n=== Final State ===');
  console.log('user balance        =', balanceAfter.toString());
  console.log('htlc balance        =', htlcBalanceAfter.toString());
  console.log('nextTargetId after  =', nextTargetIdAfter.toString());
  console.log('nextSourceId after  =', nextSourceIdAfter.toString());

  fs.writeFileSync(
    './benchmark_result.json',
    JSON.stringify(
      {
        totalRounds: TOTAL_ROUNDS,
        concurrency: CONCURRENCY,
        elapsedMs: t1 - t0,
        successCount: results.length,
        errorCount: errors.length,
        totalGasAll: totalGasAll.toString(),
        averageGasPerRound:
          results.length > 0
            ? (totalGasAll / BigInt(results.length)).toString()
            : '0',
        results,
        errors
      },
      null,
      2
    )
  );

  console.log('\nResults saved to benchmark_result.json');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});