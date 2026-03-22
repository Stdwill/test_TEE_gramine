const fs = require('fs');
const { Web3 } = require('web3');

async function main() {
  const web3 = new Web3('http://127.0.0.1:8545');

  // =========================
  // 你部署出来的地址
  // =========================
const tokenAddress = '0x3dF2b8232FF4c250E11B04f7D20Ba05d6960D954';
const htlcAddress = '0x970D15CF5A4F019c564e4314168518272b6159E6';

  // =========================
  // ABI
  // =========================
  const tokenAbi = JSON.parse(
    fs.readFileSync('./build/contracts_5_erc20access_sol_AMyToken.abi', 'utf8')
  );
  const htlcAbi = JSON.parse(
    fs.readFileSync('./build/contracts_1_Storage_sol_DualHTLC.abi', 'utf8')
  );

  const token = new web3.eth.Contract(tokenAbi, tokenAddress);
  const htlc = new web3.eth.Contract(htlcAbi, htlcAddress);

  // =========================
  // 账户：发送方和接收方都用同一个地址
  // =========================
  const accounts = await web3.eth.getAccounts();
  const user = accounts[1];

  console.log('user =', user);
  console.log('token =', tokenAddress);
  console.log('htlc  =', htlcAddress);

  // =========================
  // 你给定的 preimage 和 hashLock
  // =========================
  const preimage =
    '0x47656d696e695365637265743230323600000000000000000000000000000000';
  const hashLock =
    '0xcae3edcbd8afc3e3921154a6f6b318511a28e6cb99bcb1109b9ffcd39e76efb0';

  // 再校验一次，防止写错
  const computedHash = web3.utils.sha3(preimage, { encoding: 'hex' });
  console.log('computed keccak(preimage) =', computedHash);
  console.log(
    '注意：这里 web3.utils.sha3 是 keccak256，不是 sha256，仅用于展示。'
  );

  // 你合约里实际用的是 sha256(abi.encodePacked(_preimage))
  // 所以这里用链上逻辑为准，不在 JS 里再强行比对 sha256。
  // 你已经确认这组 preimage/hashLock 是匹配的。

  const amount = '1';
  const timelockSeconds = 3600; // 1小时

  // =========================
  // 初始状态
  // =========================
  const balanceBefore = await token.methods.balanceOf(user).call();
  const htlcBalanceBefore = await token.methods.balanceOf(htlcAddress).call();
  const nextTargetIdBefore = await htlc.methods.nextTargetId().call();
  const nextSourceIdBefore = await htlc.methods.nextSourceId().call();

  console.log('\n=== Before ===');
  console.log('user token balance       =', balanceBefore.toString());
  console.log('htlc contract balance    =', htlcBalanceBefore.toString());
  console.log('nextTargetId             =', nextTargetIdBefore.toString());
  console.log('nextSourceId             =', nextSourceIdBefore.toString());

  // 预测本次合约 ID（因为函数返回值在 send() 时拿不到，当前合约也没事件）
 const targetId = '0x' + BigInt(nextTargetIdBefore).toString(16).padStart(64, '0');
const sourceId = '0x' + BigInt(nextSourceIdBefore).toString(16).padStart(64, '0');

  console.log('predicted targetId       =', targetId);
  console.log('predicted sourceId       =', sourceId);

  // =========================
  // 1) 目标链 initiate：mint 1 token 给 HTLC 合约
  // =========================
  console.log('\n=== Step 1: targetInitiateHTLC ===');
  const receipt1 = await htlc.methods
    .targetInitiateHTLC(user, amount, hashLock, timelockSeconds)
    .send({
      from: user,
      gas: 500000
    });

  console.log('targetInitiate tx hash   =', receipt1.transactionHash);
  console.log('targetInitiate gasUsed   =', receipt1.gasUsed.toString());

  // =========================
  // 2) approve：给 HTLC 合约 1 token 授权
  // =========================
  console.log('\n=== Step 2: approve ===');
  const receipt2 = await token.methods.approve(htlcAddress, amount).send({
    from: user,
    gas: 200000
  });

  console.log('approve tx hash          =', receipt2.transactionHash);
  console.log('approve gasUsed          =', receipt2.gasUsed.toString());

  // =========================
  // 3) 源链 initiate：锁 1 token 到 HTLC 合约
  // =========================
  console.log('\n=== Step 3: sourceInitiateHTLC ===');
  const receipt3 = await htlc.methods
    .sourceInitiateHTLC(user, amount, hashLock, timelockSeconds)
    .send({
      from: user,
      gas: 500000
    });

  console.log('sourceInitiate tx hash   =', receipt3.transactionHash);
  console.log('sourceInitiate gasUsed   =', receipt3.gasUsed.toString());

  // =========================
  // 4) targetWithdraw：用 preimage 提款
  // =========================
console.log('\n=== Debug target contract ===');
const targetInfo = await htlc.methods.targetContracts(targetId).call();
console.log('target.recipient =', targetInfo.recipient);
console.log('target.hashLock  =', targetInfo.hashLock);
console.log('target.amount    =', targetInfo.amount.toString());
console.log('target.timelock  =', targetInfo.timelock.toString());
console.log('target.status    =', targetInfo.status.toString());

const latestBlock = await web3.eth.getBlock('latest');
console.log('latest block.timestamp =', latestBlock.timestamp.toString());
console.log('withdraw caller        =', user);
console.log('expected hashLock      =', hashLock);
console.log('provided preimage      =', preimage);

console.log('\n=== Step 4: targetWithdraw (call) ===');
await htlc.methods.targetWithdraw(targetId, preimage).call({
  from: user
});
console.log('targetWithdraw call passed');

console.log('\n=== Step 4: targetWithdraw (send) ===');
const receipt4 = await htlc.methods.targetWithdraw(targetId, preimage).send({
  from: user,
  gas: 500000
});

console.log('targetWithdraw tx hash   =', receipt4.transactionHash);
console.log('targetWithdraw gasUsed   =', receipt4.gasUsed.toString());

  // =========================
  // 结果检查
  // =========================
  const balanceAfter = await token.methods.balanceOf(user).call();
  const htlcBalanceAfter = await token.methods.balanceOf(htlcAddress).call();
  const allowanceAfter = await token.methods.allowance(user, htlcAddress).call();

  const targetStatusAfter = await htlc.methods.getTargetStatus(targetId).call();
  const sourceStatusAfter = await htlc.methods.getSourceStatus(sourceId).call();

  console.log('\n=== After ===');
  console.log('user token balance       =', balanceAfter.toString());
  console.log('htlc contract balance    =', htlcBalanceAfter.toString());
  console.log('allowance                =', allowanceAfter.toString());
  console.log('target status            =', targetStatusAfter.toString());
  console.log('source status            =', sourceStatusAfter.toString());

  console.log('\n=== Summary ===');
  console.log('targetInitiate gas       =', receipt1.gasUsed.toString());
  console.log('approve gas              =', receipt2.gasUsed.toString());
  console.log('sourceInitiate gas       =', receipt3.gasUsed.toString());
  console.log('targetWithdraw gas       =', receipt4.gasUsed.toString());

  const totalGas =
    BigInt(receipt1.gasUsed) +
    BigInt(receipt2.gasUsed) +
    BigInt(receipt3.gasUsed) +
    BigInt(receipt4.gasUsed);

  console.log('total gas                =', totalGas.toString());

  console.log('\n提示：');
  console.log(
    '- targetWithdraw 成功后，targetContracts[targetId] 会被删除，因此 target status 通常会变成 0'
  );
  console.log(
    '- sourceContracts[sourceId] 仍然存在，因为你当前合约设计里 targetWithdraw 不会自动删除或完成源链记录'
  );
  console.log(
    '- 所以这个测试主要用于验证 target 侧 HTLC 提款逻辑与 gas，不代表源链已完成最终结算'
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});