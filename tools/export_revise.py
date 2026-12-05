"""Export the deterministic actor used by eval_policy_all_follow.py in revise mode.

Run with the ABS training environment. The website only needs the resulting ONNX file.
"""

import argparse
import hashlib
import sys
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
import torch


SITE = Path(__file__).resolve().parents[1]
TRAINING = SITE.parent / "training"
LOGS = TRAINING / "legged_gym" / "logs"
sys.path.insert(0, str(TRAINING / "rsl_rl"))
from rsl_rl.modules import ActorCriticResidualHistory


class InferenceActor(torch.nn.Module):
    def __init__(self, actor_critic):
        super().__init__()
        self.actor_critic = actor_critic

    def forward(self, history):
        return self.actor_critic.act_inference(history)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", type=Path, default=LOGS / "go2_pos_rough_revise/261003-1631/model_10000.pt")
    parser.add_argument("--teacher", type=Path, default=LOGS / "go2_pos_risk/10_09_10-04-12_/model_18000.pt")
    parser.add_argument("--output", type=Path, default=SITE / "static/simulation/revise.onnx")
    args = parser.parse_args()

    torch.set_num_threads(1)
    torch.manual_seed(17)
    history_size = 25 * 61
    network = ActorCriticResidualHistory(
        history_size, history_size, 12, teacher_policy_path=str(args.teacher),
        history_len=25, single_obs_dim=61, residual_scale=1.0, action_clip=None,
    )
    network.load_state_dict(torch.load(args.checkpoint, map_location="cpu")["model_state_dict"])
    actor = InferenceActor(network).eval()
    sample = torch.randn(1, history_size)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with torch.no_grad():
        torch.onnx.export(actor, sample, str(args.output), opset_version=14,
                          input_names=["history"], output_names=["actions"])
        model = onnx.load(args.output)
        onnx.helper.set_model_props(model, {
            "checkpoint": "/".join(args.checkpoint.parts[-3:]),
            "checkpoint_sha256": hashlib.sha256(args.checkpoint.read_bytes()).hexdigest(),
            "actor": "ActorCriticResidualHistory.act_inference",
            "observation_history": "75 frames, indices 2:75:3, 61 values per frame",
        })
        onnx.checker.check_model(model)
        onnx.save(model, args.output)
        session = ort.InferenceSession(str(args.output), providers=["CPUExecutionProvider"])
        for history in (sample, torch.zeros_like(sample), torch.randn_like(sample) * 2):
            actual, = session.run(["actions"], {"history": history.numpy()})
            np.testing.assert_allclose(actual, actor(history).numpy(), rtol=2e-5, atol=2e-5)
    print(f"Verified {args.output} against the PyTorch actor")


if __name__ == "__main__":
    main()
